// Starting a subscription: the first invoice and payment, and what their outcome does.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createSubscription, SubscriptionError } from '../src/index.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

let payload: Payload

beforeAll(async () => {
  payload = await startApp('create-subscription')
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

const start = new Date('2027-01-31T10:00:00.000Z')

describe('createSubscription', () => {
  test('creates the first invoice and a first payment, and waits for it', async () => {
    const price = await createPrice(payload)
    const result = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test', quantity: 2 })

    expect(result.checkoutUrl).toBeTruthy()
    expect(result.subscription).toMatchObject({
      billingAnchor: start.toISOString(),
      currentPeriodEnd: '2027-02-28T10:00:00.000Z',
      currentPeriodStart: start.toISOString(),
      periodNumber: 1,
      status: 'incomplete',
    })
    const invoice = await read(payload, 'invoices', result.invoice!.id)
    expect(invoice).toMatchObject({ amount: 3630, currency: 'EUR', status: 'open', subtotal: 3000, taxAmount: 630 })
    expect(invoice.items[0]).toMatchObject({ description: 'Studio plan, 31 Jan 2027 to 28 Feb 2027', quantity: 2, taxRate: 21, unitAmount: 1500 })
    expect(invoice.subscription).toEqual(result.subscription.id)
    expect(invoice.subscriptionPeriod).toMatchObject({ end: '2027-02-28T10:00:00.000Z', start: start.toISOString() })
    expect(result.payment).toMatchObject({ amount: 3630, recurring: { mode: 'first' }, status: 'pending' })
  })

  test('becomes active when the first payment succeeds, with the saved payment method', async () => {
    const price = await createPrice(payload)
    const result = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test' })
    await settleTestPayment(payload, { outcome: 'paid', paymentId: result.payment!.id })

    const subscription = await read(payload, 'subscriptions', result.subscription.id)
    expect(subscription.status).toBe('active')
    expect(subscription.providerIds.mandateId).toMatch(/^test_mdt_/)
    expect(subscription.providerIds.customerId).toMatch(/^test_cst_/)
    expect((await read(payload, 'invoices', result.invoice!.id)).status).toBe('paid')

    // The same outcome again moves nothing.
    await expect(settleTestPayment(payload, { outcome: 'paid', paymentId: result.payment!.id })).resolves.toBeTruthy()
    expect((await read(payload, 'subscriptions', result.subscription.id)).status).toBe('active')
  })

  test('ends when the first payment fails', async () => {
    const price = await createPrice(payload)
    const result = await createSubscription(payload, { ...customer, price: price.id, provider: 'test' })
    await settleTestPayment(payload, { outcome: 'failed', paymentId: result.payment!.id })
    const subscription = await read(payload, 'subscriptions', result.subscription.id)
    expect(subscription.status).toBe('canceled')
    expect(subscription.endedAt).toBeTruthy()
  })

  test('starts a trial without charging', async () => {
    const price = await createPrice(payload, { trialDays: 14 })
    const result = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test' })
    expect(result).toMatchObject({ checkoutUrl: null, invoice: null, payment: null })
    expect(result.subscription).toMatchObject({
      billingAnchor: '2027-02-14T10:00:00.000Z',
      currentPeriodEnd: '2027-02-14T10:00:00.000Z',
      periodNumber: 0,
      status: 'trialing',
      trialEnd: '2027-02-14T10:00:00.000Z',
    })
  })

  test('refuses an inactive price', async () => {
    const price = await createPrice(payload, { active: false })
    const error = await createSubscription(payload, { ...customer, price: price.id, provider: 'test' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SubscriptionError)
    expect((error as SubscriptionError).code).toBe('price-inactive')
  })

  test('refuses a price that does not exist', async () => {
    const error = await createSubscription(payload, { ...customer, price: 999999, provider: 'test' }).catch((caught: unknown) => caught)
    expect((error as SubscriptionError).code).toBe('not-found')
  })

  test('cancels the subscription when the first payment cannot be started', async () => {
    const price = await createPrice(payload)
    // Billing refuses the invoice without customer details, so nothing is charged.
    await expect(createSubscription(payload, { price: price.id, provider: 'test' })).rejects.toThrow()
    const left = await payload.find({ collection: 'subscriptions', where: { price: { equals: price.id } } })
    expect(left.docs.map((doc) => doc.status)).toEqual(['canceled'])
  })
})
