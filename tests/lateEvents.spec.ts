// Status changes the plugin makes reach the host's onStatusChange once, with Payload and the
// request; a subscription that ends before its first payment closes its invoice and refunds a
// payment that succeeds afterwards.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { cancelSubscription, createSubscription, runRenewals } from '../src/index.js'
import { asPlugin } from '../src/write.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

let payload: Payload
const onStatusChange = vi.fn()
const onRenewal = vi.fn()

beforeAll(async () => {
  payload = await startApp('late-events', { hooks: { onRenewal, onStatusChange } })
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

beforeEach(() => {
  onStatusChange.mockClear()
  onRenewal.mockClear()
})

const start = new Date('2027-01-31T10:00:00.000Z')
const afterFirst = new Date('2027-02-28T10:00:00.000Z')

const activeSubscription = async () => {
  const price = await createPrice(payload)
  const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test' })
  await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
  return read(payload, 'subscriptions', created.subscription.id)
}

const callsFor = (id: unknown) => onStatusChange.mock.calls.map(([args]) => args).filter((args) => String(args.subscription.id) === String(id))

const refundsOf = async (paymentId: unknown) =>
  (await payload.find({ collection: 'refunds', depth: 0, where: { payment: { equals: paymentId } } })).docs as Record<string, any>[]

describe('onStatusChange', () => {
  test('fires once when a renewal run ends a subscription canceled at the period end, also when runs race', async () => {
    const subscription = await activeSubscription()
    await payload.update({ id: subscription.id, collection: 'subscriptions', context: asPlugin(), data: { cancelAtPeriodEnd: true } as never })
    onStatusChange.mockClear()
    await Promise.all([runRenewals(payload, { now: afterFirst }), runRenewals(payload, { now: afterFirst }), runRenewals(payload, { now: afterFirst })])
    await runRenewals(payload, { now: afterFirst })
    const calls = callsFor(subscription.id)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ previousStatus: 'active', subscription: { endedAt: afterFirst.toISOString(), status: 'canceled' } })
    expect(calls[0].payload).toBe(payload)
  })

  test('gets payload and the request for a change made through a request', async () => {
    const price = await createPrice(payload)
    const created = await createSubscription(payload, { ...customer, price: price.id, provider: 'test' })
    await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
    const [args] = callsFor(created.subscription.id)
    expect(args).toMatchObject({ previousStatus: 'incomplete', subscription: { status: 'active' } })
    expect(args.payload).toBe(payload)
    expect(args.req?.payload).toBe(payload)
  })

  test('onRenewal gets payload', async () => {
    const subscription = await activeSubscription()
    await runRenewals(payload, { now: afterFirst })
    const call = onRenewal.mock.calls.map(([args]) => args).find((args) => String(args.subscription.id) === String(subscription.id))
    expect(call?.payload).toBe(payload)
  })
})

describe('a subscription that ends before its first payment', () => {
  test('voids the first invoice when the first payment fails', async () => {
    const price = await createPrice(payload)
    const created = await createSubscription(payload, { ...customer, price: price.id, provider: 'test' })
    await settleTestPayment(payload, { outcome: 'failed', paymentId: created.payment!.id })
    expect((await read(payload, 'subscriptions', created.subscription.id)).status).toBe('canceled')
    expect((await read(payload, 'invoices', created.invoice!.id)).status).toBe('void')
    expect(callsFor(created.subscription.id)).toHaveLength(1)
  })

  test('refunds a first payment that succeeds after the subscription ended, once', async () => {
    const price = await createPrice(payload)
    const created = await createSubscription(payload, { ...customer, price: price.id, provider: 'test' })
    await cancelSubscription(payload, created.subscription.id, { at: 'now' })
    await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
    // A webhook that arrives again for the same payment.
    await payload.update({ id: created.payment!.id, collection: 'payments', data: { status: 'succeeded' } as never })
    expect((await read(payload, 'subscriptions', created.subscription.id)).status).toBe('canceled')
    const refunds = await refundsOf(created.payment!.id)
    expect(refunds).toHaveLength(1)
    expect(refunds[0]).toMatchObject({ amount: created.payment!.amount })
  })
})
