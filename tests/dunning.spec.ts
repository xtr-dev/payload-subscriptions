// Failed renewals: retries on a schedule, past_due, and what happens when they run out.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import type { SubscriptionHooks } from '../src/index.js'

import { createSubscription, runRenewals } from '../src/index.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

const calls: Array<[string, Record<string, unknown>, unknown]> = []
/** The hook calls for one subscription: the other tests' subscriptions are retried in the same runs. */
const callsOf = (id: unknown) => calls.filter(([, , subscription]) => subscription === id).map(([name, args]) => [name, args])
const hooks: SubscriptionHooks = {
  onPaymentFailed: (args) => {
    calls.push(['failed', { attempt: args.subscription.dunning?.attempts, nextAttemptAt: args.nextAttemptAt }, args.subscription.id])
  },
  onRenewal: (args) => {
    calls.push(['renewal', { invoice: args.invoice.id }, args.subscription.id])
  },
  onStatusChange: (args) => {
    calls.push(['status', { from: args.previousStatus, to: args.subscription.status }, args.subscription.id])
  },
}

let payload: Payload
let canceling: Payload

beforeAll(async () => {
  payload = await startApp('dunning', { hooks })
  canceling = await startApp('dunning-cancel', { retrySchedule: [2], whenRetriesRunOut: 'canceled' })
})

afterAll(async () => {
  await payload?.db.destroy?.()
  await canceling?.db.destroy?.()
})

const start = new Date('2027-01-31T10:00:00.000Z')
const renewalAt = new Date('2027-02-28T10:00:00.000Z')
const day = 24 * 60 * 60 * 1000
const at = (days: number) => new Date(renewalAt.getTime() + days * day)

/** A subscription whose renewal on 28 February fails. */
const failingSubscription = async (on: Payload = payload) => {
  const price = await createPrice(on)
  const created = await createSubscription(on, { ...customer, at: start, metadata: { testRenewalOutcome: 'failed' }, price: price.id, provider: 'test' })
  await settleTestPayment(on, { outcome: 'paid', paymentId: created.payment!.id })
  calls.length = 0
  await runRenewals(on, { now: renewalAt })
  return read(on, 'subscriptions', created.subscription.id)
}

const paymentsFor = async (on: Payload, invoice: unknown) =>
  (await on.find({ collection: 'payments', depth: 0, sort: 'createdAt', where: { invoice: { equals: invoice } } })).docs as Record<string, any>[]

describe('a failed renewal', () => {
  test('is past due, with the first retry a day later, and the host is told', async () => {
    const subscription = await failingSubscription()
    expect(subscription.status).toBe('past_due')
    expect(subscription.dunning).toMatchObject({ attempts: 1, firstFailedAt: renewalAt.toISOString(), nextAttemptAt: at(1).toISOString() })
    expect(callsOf(subscription.id)).toEqual([
      ['status', { from: 'active', to: 'past_due' }],
      ['failed', { attempt: 1, nextAttemptAt: at(1) }],
    ])
  })

  test('is not retried before its time', async () => {
    const subscription = await failingSubscription()
    await runRenewals(payload, { now: at(0.5) })
    expect(await paymentsFor(payload, subscription.dunning.invoice)).toHaveLength(1)
  })

  test('is retried on the same invoice, and a retry that succeeds makes it active again', async () => {
    const subscription = await failingSubscription()
    await payload.update({ id: subscription.id, collection: 'subscriptions', data: { metadata: {} } as never })
    calls.length = 0
    const result = await runRenewals(payload, { now: at(1) })
    expect(result.retried).toContain(subscription.id)

    const payments = await paymentsFor(payload, subscription.dunning.invoice)
    expect(payments.map((payment) => payment.status)).toEqual(['failed', 'succeeded'])
    const paid = await read(payload, 'subscriptions', subscription.id)
    expect(paid.status).toBe('active')
    expect(paid.dunning).toMatchObject({ attempts: 0 })
    expect(paid.dunning.invoice ?? null).toBeNull()
    expect((await read(payload, 'invoices', subscription.dunning.invoice)).status).toBe('paid')
    expect(callsOf(subscription.id)).toEqual([
      ['status', { from: 'past_due', to: 'active' }],
      ['renewal', { invoice: subscription.dunning.invoice }],
    ])
  })

  test('follows the schedule, and is unpaid when the retries run out', async () => {
    const subscription = await failingSubscription()
    for (const days of [1, 3, 5, 7]) {
      await runRenewals(payload, { now: at(days) })
    }
    const unpaid = await read(payload, 'subscriptions', subscription.id)
    expect(unpaid.status).toBe('unpaid')
    expect(unpaid.dunning).toMatchObject({ attempts: 5 })
    expect(unpaid.dunning.nextAttemptAt ?? null).toBeNull()
    expect((await read(payload, 'invoices', subscription.dunning.invoice)).status).toBe('uncollectible')
    expect(await paymentsFor(payload, subscription.dunning.invoice)).toHaveLength(5)

    await runRenewals(payload, { now: at(30) })
    expect(await paymentsFor(payload, subscription.dunning.invoice)).toHaveLength(5)
  })

  test('can end the subscription when the retries run out', async () => {
    const subscription = await failingSubscription(canceling)
    await runRenewals(canceling, { now: at(2) })
    const ended = await read(canceling, 'subscriptions', subscription.id)
    expect(ended.status).toBe('canceled')
    expect(ended.endedAt).toBeTruthy()
  })
})
