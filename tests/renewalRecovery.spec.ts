// A renewal whose process stops between two of its writes: the period it claimed is charged
// once by a later run, or it waits in a state the host can find, and nothing is charged twice.
//
// A stop is simulated by an operation that never returns: the renewal waits on it forever, so
// nothing after it runs and no `catch` sees it. At the end of each test the operation is
// released with an error, so the stale renewal wakes up after the recovery, as a process
// that was only paused would.
import type { Payload } from 'payload'

import type { PaymentProvider } from '@xtr-dev/payload-billing'

import { settleTestPayment, testProvider } from '@xtr-dev/payload-billing'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { cancelSubscription, changeSubscriptionPlan, createSubscription, runRenewals } from '../src/index.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

let payload: Payload

const start = new Date('2027-01-31T10:00:00.000Z')
const afterFirst = new Date('2027-02-28T10:00:00.000Z')
/** Later than the renewal's lease of 10 minutes, and before the claimed period ends. */
const recoveryRun = new Date(afterFirst.getTime() + 11 * 60 * 1000)

/** `invoice` stops before the invoice is created, `afterInvoice` right after it. */
type Stop = 'afterInvoice' | 'invoice' | 'payment' | 'provider' | null

/** Where the next renewal stops, and the operations that are waiting there. */
let stopAt: Stop = null
const stopped: Array<(error: Error) => void> = []
/** Lets the renewal stopped right after its invoice go on, as a paused process would. */
let resumeAfterInvoice: (() => void) | null = null
let providerCalls = 0

const stop = () =>
  new Promise<never>((_resolve, reject) => {
    stopped.push(reject)
  })

beforeAll(async () => {
  const base = testProvider({ enabled: true }) as PaymentProvider
  const provider: PaymentProvider = {
    ...base,
    initPayment: async (...args: Parameters<typeof base.initPayment>) => {
      const result = await base.initPayment(...args)
      providerCalls++
      if (stopAt === 'provider') {
        stopAt = null
        // The payment exists at the provider, and its document is never stored.
        await stop()
      }
      return result
    },
  }
  payload = await startApp('renewal-recovery', {}, [provider])
  const create = payload.create.bind(payload)
  payload.create = ((args: Parameters<Payload['create']>[0]) => {
    if (stopAt === 'invoice' && args.collection === 'invoices') {
      stopAt = null
      return stop()
    }
    if (stopAt === 'afterInvoice' && args.collection === 'invoices') {
      stopAt = null
      return create(args as never).then(
        (invoice) =>
          new Promise<never>((resolve, reject) => {
            stopped.push(reject)
            resumeAfterInvoice = () => resolve(invoice as never)
          }),
      )
    }
    if (stopAt === 'payment' && args.collection === 'payments') {
      stopAt = null
      return stop()
    }
    return create(args as never)
  }) as Payload['create']
})

afterEach(async () => {
  stopAt = null
  resumeAfterInvoice = null
  // Wakes the stale renewals, which find the period settled by another run.
  for (const reject of stopped.splice(0)) {
    reject(new Error('The process of this renewal stopped'))
  }
  await new Promise((resolve) => setTimeout(resolve, 200))
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

const activeSubscription = async (data: Record<string, unknown> = {}) => {
  const price = await createPrice(payload)
  const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test', ...data })
  await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
  return { price, subscription: await read(payload, 'subscriptions', created.subscription.id) }
}

const invoicesOf = async (subscriptionId: unknown) =>
  (await payload.find({ collection: 'invoices', depth: 0, sort: 'createdAt', where: { subscription: { equals: subscriptionId } } })).docs as Record<string, any>[]

const paymentsOf = async (invoiceId: unknown) =>
  (await payload.find({ collection: 'payments', depth: 0, where: { invoice: { equals: invoiceId } } })).docs as Record<string, any>[]

/** Starts a renewal that stops at `where`, and resolves once it has stopped. */
const renewAndStop = async (subscriptionId: unknown, where: Exclude<Stop, null>, now = afterFirst) => {
  stopAt = where
  void runRenewals(payload, { now })
  for (let attempt = 0; attempt < 200; attempt++) {
    if (stopped.length > 0) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`The renewal of ${String(subscriptionId)} did not reach ${where}`)
}

describe('a renewal that stops after its claim', () => {
  test('is charged by the next run, once', async () => {
    const { subscription } = await activeSubscription()
    await renewAndStop(subscription.id, 'invoice')

    const claimed = await read(payload, 'subscriptions', subscription.id)
    expect(claimed).toMatchObject({ periodNumber: 2, renewalCharge: 'invoice', status: 'active' })
    expect(await invoicesOf(subscription.id)).toHaveLength(1)

    // A run within the lease leaves the renewal to the process that holds it.
    const early = await runRenewals(payload, { now: new Date(afterFirst.getTime() + 60_000) })
    expect(early.renewed).not.toContain(subscription.id)

    const result = await runRenewals(payload, { now: recoveryRun })
    expect(result.renewed).toContain(subscription.id)
    const invoices = await invoicesOf(subscription.id)
    expect(invoices).toHaveLength(2)
    expect(invoices[1]).toMatchObject({
      status: 'paid',
      subscriptionPeriod: { end: '2027-03-31T10:00:00.000Z', start: '2027-02-28T10:00:00.000Z' },
    })
    expect(await paymentsOf(invoices[1].id)).toHaveLength(1)
    const renewed = await read(payload, 'subscriptions', subscription.id)
    expect(renewed).toMatchObject({ periodNumber: 2, status: 'active' })
    expect(renewed.renewalCharge ?? null).toBeNull()

    // Later runs change nothing for this period.
    await runRenewals(payload, { now: new Date(recoveryRun.getTime() + 60 * 60 * 1000) })
    expect(await invoicesOf(subscription.id)).toHaveLength(2)
  })

  test('applies the plan change it claimed', async () => {
    const { subscription } = await activeSubscription()
    const yearly = await createPrice(payload, { amount: 15000, interval: 'year', name: 'Studio plan, yearly' })
    await changeSubscriptionPlan(payload, subscription.id, { at: 'periodEnd', price: yearly.id })
    // The plan change is written before the invoice is created, so the stop comes after it.
    await renewAndStop(subscription.id, 'invoice')
    await runRenewals(payload, { now: recoveryRun })
    const changed = await read(payload, 'subscriptions', subscription.id)
    expect(changed).toMatchObject({ currentPeriodEnd: '2028-02-28T10:00:00.000Z', periodNumber: 1, price: yearly.id })
    expect(changed.pendingChange?.price ?? null).toBeNull()
    const invoices = await invoicesOf(subscription.id)
    expect(invoices).toHaveLength(2)
    expect(invoices[1]).toMatchObject({ status: 'paid', subtotal: 15000 })
  })
})

describe('a renewal that stops after its claim, of a subscription canceled at once', () => {
  test('charges nothing and closes the charge', async () => {
    const { subscription } = await activeSubscription()
    await renewAndStop(subscription.id, 'invoice')
    await cancelSubscription(payload, subscription.id, { at: 'now' })
    providerCalls = 0
    await runRenewals(payload, { now: recoveryRun })
    expect(providerCalls).toBe(0)
    expect(await invoicesOf(subscription.id)).toHaveLength(1)
    const canceled = await read(payload, 'subscriptions', subscription.id)
    expect(canceled.status).toBe('canceled')
    expect(canceled.renewalCharge ?? null).toBeNull()
  })
})

describe('a renewal that stops after its invoice', () => {
  test('pays that invoice, without a second invoice', async () => {
    const { subscription } = await activeSubscription()
    await renewAndStop(subscription.id, 'afterInvoice')
    const waiting = await invoicesOf(subscription.id)
    expect(waiting).toHaveLength(2)
    expect(waiting[1].status).toBe('open')

    const result = await runRenewals(payload, { now: recoveryRun })
    expect(result.renewed).toContain(subscription.id)
    const invoices = await invoicesOf(subscription.id)
    expect(invoices).toHaveLength(2)
    expect(invoices[1].status).toBe('paid')
    expect(await paymentsOf(invoices[1].id)).toHaveLength(1)
    expect((await read(payload, 'subscriptions', subscription.id)).renewalCharge ?? null).toBeNull()
  })

  test('a paused renewal that goes on after the recovery changes nothing', async () => {
    const { subscription } = await activeSubscription()
    await renewAndStop(subscription.id, 'afterInvoice')
    await runRenewals(payload, { now: recoveryRun })
    providerCalls = 0
    resumeAfterInvoice!()
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(providerCalls).toBe(0)
    const invoices = await invoicesOf(subscription.id)
    expect(invoices.map((doc) => doc.status)).toEqual(['paid', 'paid'])
    expect(await paymentsOf(invoices[1].id)).toHaveLength(1)
    expect(await read(payload, 'subscriptions', subscription.id)).toMatchObject({ periodNumber: 2, status: 'active' })
  })
})

describe('a renewal that stops after it started the payment', () => {
  test('is not charged again before the host looks, because the provider may have the payment', async () => {
    const { subscription } = await activeSubscription()
    providerCalls = 0
    await renewAndStop(subscription.id, 'payment')
    expect(providerCalls).toBe(0)

    const result = await runRenewals(payload, { now: recoveryRun })
    expect(result.failed.map((entry) => entry.subscriptionId)).toContain(subscription.id)
    expect(providerCalls).toBe(0)
    expect(await read(payload, 'subscriptions', subscription.id)).toMatchObject({ renewalCharge: 'unknown', status: 'active' })
  })
})

describe('a renewal that stops while the provider creates its payment', () => {
  test('is not charged again, and waits as unknown for the host', async () => {
    const { subscription } = await activeSubscription()
    providerCalls = 0
    await renewAndStop(subscription.id, 'provider')
    expect(providerCalls).toBe(1)

    const result = await runRenewals(payload, { now: recoveryRun })
    expect(result.failed.map((entry) => entry.subscriptionId)).toContain(subscription.id)
    expect(providerCalls).toBe(1)
    const unknown = await payload.find({ collection: 'subscriptions', where: { renewalCharge: { equals: 'unknown' } } })
    expect(unknown.docs.map((doc) => doc.id)).toContain(subscription.id)
    expect(await read(payload, 'subscriptions', subscription.id)).toMatchObject({ periodNumber: 2, status: 'active' })

    // Every later run leaves it as it is.
    await runRenewals(payload, { now: new Date(recoveryRun.getTime() + 20 * 60 * 1000) })
    expect(providerCalls).toBe(1)
    expect(await invoicesOf(subscription.id)).toHaveLength(2)
  })

  test('is settled when the host marks the invoice paid', async () => {
    const { subscription } = await activeSubscription()
    await renewAndStop(subscription.id, 'provider')
    await runRenewals(payload, { now: recoveryRun })
    const invoice = (await invoicesOf(subscription.id))[1]
    await payload.update({ id: invoice.id, collection: 'invoices', data: { status: 'paid' } as never })

    providerCalls = 0
    const result = await runRenewals(payload, { now: new Date(recoveryRun.getTime() + 20 * 60 * 1000) })
    expect(result.renewed).toContain(subscription.id)
    expect(providerCalls).toBe(0)
    const settled = await read(payload, 'subscriptions', subscription.id)
    expect(settled).toMatchObject({ periodNumber: 2, status: 'active' })
    expect(settled.renewalCharge ?? null).toBeNull()
  })

  test('is charged on a new invoice when the host voids the invoice', async () => {
    const { subscription } = await activeSubscription()
    await renewAndStop(subscription.id, 'provider')
    await runRenewals(payload, { now: recoveryRun })
    const invoice = (await invoicesOf(subscription.id))[1]
    await payload.update({ id: invoice.id, collection: 'invoices', data: { status: 'void' } as never })

    providerCalls = 0
    const result = await runRenewals(payload, { now: new Date(recoveryRun.getTime() + 20 * 60 * 1000) })
    expect(result.renewed).toContain(subscription.id)
    expect(providerCalls).toBe(1)
    const invoices = await invoicesOf(subscription.id)
    expect(invoices.map((doc) => doc.status)).toEqual(['paid', 'void', 'paid'])
    expect((await read(payload, 'subscriptions', subscription.id)).renewalCharge ?? null).toBeNull()
  })
})

describe('a renewal that stops after its payment is stored', () => {
  test('is finished by the next run without a second payment', async () => {
    const { subscription } = await activeSubscription({ metadata: { testRenewalOutcome: 'pending' } })
    // The stop is in the lookup of the stored payment, which follows its create.
    const findByID = payload.findByID.bind(payload)
    let armed = true
    payload.findByID = ((args: Parameters<Payload['findByID']>[0]) => {
      if (armed && args.collection === 'payments') {
        armed = false
        return stop()
      }
      return findByID(args as never)
    }) as Payload['findByID']
    try {
      void runRenewals(payload, { now: afterFirst })
      for (let attempt = 0; attempt < 200 && stopped.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(stopped).toHaveLength(1)
      const invoice = (await invoicesOf(subscription.id))[1]
      expect(await paymentsOf(invoice.id)).toHaveLength(1)

      providerCalls = 0
      const result = await runRenewals(payload, { now: recoveryRun })
      expect(result.renewed).toContain(subscription.id)
      expect(providerCalls).toBe(0)
      const waiting = await read(payload, 'subscriptions', subscription.id)
      expect(waiting).toMatchObject({ status: 'active' })
      expect(waiting.dunning.invoice).toBe(invoice.id)
      expect(waiting.renewalCharge ?? null).toBeNull()
    } finally {
      payload.findByID = findByID
    }
  })
})
