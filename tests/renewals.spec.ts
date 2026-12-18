// Renewals: each ended period is charged once, through the saved payment method, with an
// invoice of its own.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createSubscription, runRenewals } from '../src/index.js'
import { asPlugin } from '../src/write.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

let payload: Payload

beforeAll(async () => {
  payload = await startApp('renewals')
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

const start = new Date('2027-01-31T10:00:00.000Z')
const afterFirst = new Date('2027-02-28T10:00:00.000Z')

/** An active subscription that started at `start` and paid its first period. */
const activeSubscription = async (data: Record<string, unknown> = {}, priceData: Record<string, unknown> = {}) => {
  const price = await createPrice(payload, priceData)
  const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test', ...data })
  await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
  return { price, subscription: await read(payload, 'subscriptions', created.subscription.id) }
}

const invoicesOf = async (subscriptionId: unknown) =>
  (await payload.find({ collection: 'invoices', depth: 0, sort: 'createdAt', where: { subscription: { equals: subscriptionId } } })).docs as Record<string, any>[]

const set = (id: unknown, data: Record<string, unknown>) =>
  payload.update({ id: id as string, collection: 'subscriptions', context: asPlugin(), data: data as never })

describe('runRenewals', () => {
  test('charges the next period through the saved payment method', async () => {
    const { subscription } = await activeSubscription()
    const result = await runRenewals(payload, { now: afterFirst })
    expect(result.renewed).toContain(subscription.id)

    const renewed = await read(payload, 'subscriptions', subscription.id)
    expect(renewed).toMatchObject({
      currentPeriodEnd: '2027-03-31T10:00:00.000Z',
      currentPeriodStart: '2027-02-28T10:00:00.000Z',
      periodNumber: 2,
      status: 'active',
    })
    const invoices = await invoicesOf(subscription.id)
    expect(invoices).toHaveLength(2)
    expect(invoices[1]).toMatchObject({ amount: 1815, status: 'paid' })
    expect(invoices[1].items[0].description).toBe('Studio plan, 28 Feb 2027 to 31 Mar 2027')
    expect(invoices[1].number).not.toBe(invoices[0].number)
    const payments = await payload.find({ collection: 'payments', where: { invoice: { equals: invoices[1].id } } })
    expect(payments.docs[0]).toMatchObject({ recurring: { mandateId: subscription.providerIds.mandateId, mode: 'renewal' }, status: 'succeeded' })
  })

  test('leaves a period that has not ended', async () => {
    const { subscription } = await activeSubscription()
    const result = await runRenewals(payload, { now: new Date(afterFirst.getTime() - 1000) })
    expect(result.renewed).not.toContain(subscription.id)
    expect(await invoicesOf(subscription.id)).toHaveLength(1)
  })

  test('charges a period once, also when two runs race', async () => {
    const { subscription } = await activeSubscription()
    await Promise.all([runRenewals(payload, { now: afterFirst }), runRenewals(payload, { now: afterFirst }), runRenewals(payload, { now: afterFirst })])
    await runRenewals(payload, { now: afterFirst })
    expect(await invoicesOf(subscription.id)).toHaveLength(2)
    expect((await read(payload, 'subscriptions', subscription.id)).periodNumber).toBe(2)
  })

  test('renews one period per run when several were missed', async () => {
    const { subscription } = await activeSubscription()
    const late = new Date('2027-06-01T00:00:00.000Z')
    await runRenewals(payload, { now: late })
    expect((await read(payload, 'subscriptions', subscription.id)).currentPeriodEnd).toBe('2027-03-31T10:00:00.000Z')
    await runRenewals(payload, { now: late })
    expect((await read(payload, 'subscriptions', subscription.id)).currentPeriodEnd).toBe('2027-04-30T10:00:00.000Z')
  })

  test('ends a subscription canceled at the period end, without a charge', async () => {
    const { subscription } = await activeSubscription()
    await set(subscription.id, { cancelAtPeriodEnd: true })
    const result = await runRenewals(payload, { now: afterFirst })
    expect(result.ended).toContain(subscription.id)
    expect(await read(payload, 'subscriptions', subscription.id)).toMatchObject({ endedAt: afterFirst.toISOString(), status: 'canceled' })
    expect(await invoicesOf(subscription.id)).toHaveLength(1)
  })

  test('a failed renewal makes the subscription past due', async () => {
    const { subscription } = await activeSubscription({ metadata: { testRenewalOutcome: 'failed' } })
    await runRenewals(payload, { now: afterFirst })
    const renewed = await read(payload, 'subscriptions', subscription.id)
    expect(renewed.status).toBe('past_due')
    expect(renewed.dunning).toMatchObject({ attempts: 1 })
    expect(renewed.dunning.invoice).toBe((await invoicesOf(subscription.id))[1].id)
  })

  test('a renewal that waits for the customer keeps the subscription active until it settles', async () => {
    const { subscription } = await activeSubscription({ metadata: { testRenewalOutcome: 'pending' } })
    await runRenewals(payload, { now: afterFirst })
    const waiting = await read(payload, 'subscriptions', subscription.id)
    expect(waiting.status).toBe('active')
    const invoice = (await invoicesOf(subscription.id))[1]
    expect(waiting.dunning.invoice).toBe(invoice.id)
    const payment = (await payload.find({ collection: 'payments', where: { invoice: { equals: invoice.id } } })).docs[0]
    await settleTestPayment(payload, { outcome: 'paid', paymentId: payment.id })
    const paid = await read(payload, 'subscriptions', subscription.id)
    expect(paid.status).toBe('active')
    expect(paid.dunning.invoice ?? null).toBeNull()
  })

  test('applies a plan change that waits for the period end', async () => {
    const { subscription } = await activeSubscription()
    const yearly = await createPrice(payload, { amount: 15000, interval: 'year', name: 'Studio plan, yearly' })
    await set(subscription.id, { pendingChange: { price: yearly.id, quantity: 1 } })
    await runRenewals(payload, { now: afterFirst })
    const changed = await read(payload, 'subscriptions', subscription.id)
    expect(changed).toMatchObject({
      billingAnchor: afterFirst.toISOString(),
      currentPeriodEnd: '2028-02-28T10:00:00.000Z',
      periodNumber: 1,
      price: yearly.id,
    })
    expect(changed.pendingChange?.price ?? null).toBeNull()
    expect((await invoicesOf(subscription.id))[1]).toMatchObject({ subtotal: 15000 })
  })

  describe('at the end of a trial', () => {
    test('asks the customer to pay, and becomes active when they do', async () => {
      const price = await createPrice(payload, { trialDays: 14 })
      const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test' })
      await runRenewals(payload, { now: new Date('2027-02-14T10:00:00.000Z') })

      const waiting = await read(payload, 'subscriptions', created.subscription.id)
      expect(waiting).toMatchObject({ currentPeriodEnd: '2027-03-14T10:00:00.000Z', periodNumber: 1, status: 'past_due' })
      const invoice = (await invoicesOf(created.subscription.id))[0]
      const payment = (await payload.find({ collection: 'payments', where: { invoice: { equals: invoice.id } } })).docs[0] as Record<string, any>
      expect(payment).toMatchObject({ recurring: { mode: 'first' }, status: 'pending' })
      expect(payment.checkoutUrl).toBeTruthy()

      await settleTestPayment(payload, { outcome: 'paid', paymentId: payment.id })
      const paid = await read(payload, 'subscriptions', created.subscription.id)
      expect(paid.status).toBe('active')
      expect(paid.providerIds.mandateId).toMatch(/^test_mdt_/)
    })
  })
})

describe('the job task', () => {
  test('is registered and runs the renewals', async () => {
    const { RENEWAL_TASK_SLUG } = await import('../src/index.js')
    expect(payload.config.jobs.tasks?.map((task) => task.slug)).toContain(RENEWAL_TASK_SLUG)
    await payload.jobs.queue({ input: {}, task: RENEWAL_TASK_SLUG as never })
    const ran = await payload.jobs.run({ limit: 5 })
    expect(ran).toBeTruthy()
  })
})
