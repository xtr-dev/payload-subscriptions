// Subscriptions on Mollie and Stripe, with their clients replaced by mocks: the first payment
// asks the provider to save the payment method, the webhook's path stores it on the
// subscription, and renewals charge it without the customer.
import type { Payload } from 'payload'

import { syncPaymentFromProvider } from '@xtr-dev/payload-billing'
import { mollieProvider } from '@xtr-dev/payload-billing/mollie'
import { stripeProvider } from '@xtr-dev/payload-billing/stripe'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { createSubscription, runRenewals } from '../src/index.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

// Where billing's providers keep their client on the Payload instance.
const MOLLIE = Symbol.for('@xtr-dev/payload-billing/mollie')
const STRIPE = Symbol.for('@xtr-dev/payload-billing/stripe')

const mollie = {
  customers: { create: vi.fn() },
  paymentRefunds: { page: vi.fn(() => Promise.resolve([])) },
  payments: { create: vi.fn(), get: vi.fn() },
}
const stripe = {
  customers: { create: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn() },
}

let payload: Payload

beforeAll(async () => {
  payload = await startApp('providers', {}, [
    mollieProvider({ apiKey: 'test_not_a_real_key', redirectUrl: 'https://example.com/back', webhookUrl: 'https://example.com/hook' }),
    stripeProvider({ secretKey: 'sk_test_not_a_real_key' }),
  ])
  ;(payload as any)[MOLLIE] = mollie
  ;(payload as any)[STRIPE] = stripe
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

beforeEach(() => {
  vi.clearAllMocks()
})

const start = new Date('2027-01-31T10:00:00.000Z')
let sequence = 0
const nextId = (prefix: string) => `${prefix}_${process.pid}_${++sequence}`

describe('Mollie', () => {
  test('a subscription saves the mandate with its first payment and renews with it', async () => {
    const price = await createPrice(payload)
    mollie.customers.create.mockResolvedValue({ id: 'cst_1' })
    const firstId = nextId('tr')
    mollie.payments.create.mockResolvedValueOnce({ _links: { checkout: { href: 'https://mollie.test/pay' } }, id: firstId, status: 'open' })
    const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'mollie' })

    expect(mollie.payments.create).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'cst_1', sequenceType: 'first' }))
    expect(created.payment?.checkoutUrl).toBe('https://mollie.test/pay')

    // Mollie calls the webhook; the provider fetches the payment.
    mollie.payments.get.mockResolvedValue({ customerId: 'cst_1', id: firstId, mandateId: 'mdt_1', status: 'paid' })
    await syncPaymentFromProvider(payload, created.payment!.id)
    const paid = await read(payload, 'subscriptions', created.subscription.id)
    expect(paid.status).toBe('active')
    expect(paid.providerIds).toMatchObject({ customerId: 'cst_1', mandateId: 'mdt_1' })

    const renewalId = nextId('tr')
    mollie.payments.create.mockResolvedValueOnce({ _links: {}, id: renewalId, status: 'pending' })
    await runRenewals(payload, { now: new Date(paid.currentPeriodEnd) })
    expect(mollie.payments.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ customerId: 'cst_1', mandateId: 'mdt_1', sequenceType: 'recurring' }),
    )
    const renewing = await read(payload, 'subscriptions', created.subscription.id)
    expect(renewing.status).toBe('active')
    expect(renewing.dunning.invoice).toBeTruthy()

    // The direct debit fails days later.
    const renewal = (await payload.find({ collection: 'payments', depth: 0, where: { providerId: { equals: renewalId } } })).docs[0]
    mollie.payments.get.mockResolvedValue({ id: renewalId, status: 'failed' })
    await syncPaymentFromProvider(payload, renewal.id)
    expect((await read(payload, 'subscriptions', created.subscription.id)).status).toBe('past_due')
  })
})

describe('Stripe', () => {
  const intent = (id: string, over: Record<string, unknown> = {}) => ({
    amount: 1815,
    client_secret: `${id}_secret`,
    currency: 'eur',
    id,
    last_payment_error: null,
    status: 'requires_payment_method',
    ...over,
  })

  const activeOnStripe = async () => {
    const price = await createPrice(payload)
    stripe.customers.create.mockResolvedValue({ id: 'cus_1' })
    const firstId = nextId('pi')
    stripe.paymentIntents.create.mockResolvedValueOnce(intent(firstId))
    const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'stripe' })
    expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_1', setup_future_usage: 'off_session' }))

    stripe.paymentIntents.retrieve.mockResolvedValue(intent(firstId, { customer: 'cus_1', payment_method: 'pm_1', status: 'succeeded' }))
    await syncPaymentFromProvider(payload, created.payment!.id)
    return read(payload, 'subscriptions', created.subscription.id)
  }

  test('a subscription saves the payment method and renews off session', async () => {
    const subscription = await activeOnStripe()
    expect(subscription).toMatchObject({ providerIds: { customerId: 'cus_1', mandateId: 'pm_1' }, status: 'active' })

    stripe.paymentIntents.create.mockResolvedValueOnce(intent(nextId('pi'), { status: 'succeeded' }))
    const result = await runRenewals(payload, { now: new Date(subscription.currentPeriodEnd) })
    expect(result.renewed).toContain(subscription.id)
    expect(stripe.paymentIntents.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirm: true, customer: 'cus_1', off_session: true, payment_method: 'pm_1' }),
    )
    const renewed = await read(payload, 'subscriptions', subscription.id)
    expect(renewed.status).toBe('active')
    expect(renewed.dunning.invoice ?? null).toBeNull()
  })

  test('a declined renewal makes the subscription past due', async () => {
    const subscription = await activeOnStripe()
    stripe.paymentIntents.create.mockRejectedValueOnce(
      Object.assign(new Error('Your card was declined.'), {
        code: 'card_declined',
        payment_intent: intent(nextId('pi'), { last_payment_error: { code: 'card_declined' } }),
        type: 'StripeCardError',
      }),
    )
    await runRenewals(payload, { now: new Date(subscription.currentPeriodEnd) })
    const pastDue = await read(payload, 'subscriptions', subscription.id)
    expect(pastDue.status).toBe('past_due')
    expect(pastDue.dunning.attempts).toBe(1)
  })
})
