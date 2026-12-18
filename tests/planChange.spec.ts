// Cancellation and plan changes: an upgrade now for the difference, a downgrade at the
// period end.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import {
  cancelSubscription,
  changeSubscriptionPlan,
  createSubscription,
  getSubscriptionStatus,
  payOpenInvoice,
  resumeSubscription,
  runRenewals,
  SubscriptionError,
} from '../src/index.js'
import { idOf } from '../src/types.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

const planChanges: Array<Record<string, unknown>> = []
let payload: Payload

beforeAll(async () => {
  payload = await startApp('plan-changes', {
    hooks: {
      onPlanChange: ({ from, subscription, to }) => {
        planChanges.push({ from: from.price, subscription: subscription.id, to: to.price })
      },
    },
  })
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

// December 2026: 31 days; on 18 December 14 remain.
const start = new Date('2026-12-01T00:00:00.000Z')
const midway = new Date('2026-12-18T00:00:00.000Z')

const active = async (priceData: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => {
  const price = await createPrice(payload, priceData)
  const created = await createSubscription(payload, { ...customer, at: start, price: price.id, provider: 'test', ...data })
  await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
  return { price, subscription: await read(payload, 'subscriptions', created.subscription.id) }
}

const codeOf = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(SubscriptionError)
  return (error as SubscriptionError).code
}

describe('changeSubscriptionPlan', () => {
  test('an upgrade charges the difference now and switches once paid, keeping the period', async () => {
    const { price, subscription } = await active()
    const kiln = await createPrice(payload, { amount: 3000, name: 'Kiln plan' })
    const result = await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: kiln.id })

    expect(result.applied).toBe(true)
    expect(result.proration).toMatchObject({ amountDue: 678, charge: 1355, credit: 677 })
    const invoice = await read(payload, 'invoices', result.invoice!.id)
    expect(invoice.items.map((item: Record<string, unknown>) => [item.description, item.unitAmount, item.taxRate])).toEqual([
      ['Kiln plan, 18 Dec 2026 to 31 Dec 2026', 1355, 21],
      ['Credit for unused time on Studio plan, 18 Dec 2026 to 31 Dec 2026', -677, 21],
    ])
    expect(invoice).toMatchObject({ amount: 820, status: 'paid' })
    expect(result.payment).toMatchObject({ recurring: { mode: 'renewal' }, status: 'succeeded' })

    const changed = await read(payload, 'subscriptions', subscription.id)
    expect(changed).toMatchObject({ currentPeriodEnd: subscription.currentPeriodEnd, price: kiln.id, status: 'active' })
    expect(changed.pendingUpgrade?.invoice ?? null).toBeNull()
    expect(planChanges).toContainEqual({ from: price.id, subscription: subscription.id, to: kiln.id })
  })

  test('an upgrade whose payment fails changes nothing', async () => {
    const { price, subscription } = await active({}, { metadata: { testRenewalOutcome: 'failed' } })
    const kiln = await createPrice(payload, { amount: 3000, name: 'Kiln plan' })
    const result = await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: kiln.id })
    expect(result).toMatchObject({ applied: false })
    const unchanged = await read(payload, 'subscriptions', subscription.id)
    expect(unchanged).toMatchObject({ price: price.id, status: 'active' })
    expect(unchanged.pendingUpgrade?.invoice ?? null).toBeNull()
  })

  test('an upgrade that waits for the customer switches when they pay, and blocks a second change', async () => {
    const { subscription } = await active({}, { metadata: { testRenewalOutcome: 'pending' } })
    const kiln = await createPrice(payload, { amount: 3000, name: 'Kiln plan' })
    const result = await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: kiln.id })
    expect(result.applied).toBe(false)
    expect(result.checkoutUrl).toBeTruthy()
    expect(await codeOf(changeSubscriptionPlan(payload, subscription.id, { now: midway, price: kiln.id }))).toBe('change-in-progress')

    await settleTestPayment(payload, { outcome: 'paid', paymentId: result.payment!.id })
    expect((await read(payload, 'subscriptions', subscription.id)).price).toBe(kiln.id)
  })

  test('a downgrade waits for the period end', async () => {
    const { price, subscription } = await active({ amount: 3000 })
    const small = await createPrice(payload, { amount: 1500, name: 'Small plan' })
    const result = await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: small.id })
    expect(result).toMatchObject({ applied: false, at: 'periodEnd', invoice: null, payment: null })
    const waiting = await read(payload, 'subscriptions', subscription.id)
    expect(waiting.price).toBe(price.id)
    expect(waiting.pendingChange).toMatchObject({ price: small.id, quantity: 1 })

    await runRenewals(payload, { now: new Date(waiting.currentPeriodEnd) })
    expect((await read(payload, 'subscriptions', subscription.id)).price).toBe(small.id)
    expect(planChanges).toContainEqual({ from: price.id, subscription: subscription.id, to: small.id })
  })

  test('a downgrade asked for now applies at once and returns the credit', async () => {
    const { subscription } = await active({ amount: 3100 })
    const small = await createPrice(payload, { amount: 1550, name: 'Small plan' })
    const result = await changeSubscriptionPlan(payload, subscription.id, { at: 'now', now: midway, price: small.id })
    expect(result).toMatchObject({ applied: true, invoice: null, payment: null, proration: { amountDue: 0, creditLeft: 700 } })
    expect((await read(payload, 'subscriptions', subscription.id)).price).toBe(small.id)
  })

  test('a larger quantity of the same price is an upgrade', async () => {
    const { price, subscription } = await active()
    const result = await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: price.id, quantity: 2 })
    expect(result.proration).toMatchObject({ amountDue: 678, charge: 1355, credit: 677 })
    expect(await read(payload, 'subscriptions', subscription.id)).toMatchObject({ quantity: 2 })
  })

  test('the current price withdraws a change that waits for the period end', async () => {
    const { price, subscription } = await active({ amount: 3000 })
    const small = await createPrice(payload, { amount: 1500, name: 'Small plan' })
    await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: small.id })
    await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: price.id })
    expect((await read(payload, 'subscriptions', subscription.id)).pendingChange?.price ?? null).toBeNull()
  })

  test('another interval waits for the period end, and cannot be asked for now', async () => {
    const { subscription } = await active()
    const yearly = await createPrice(payload, { amount: 15000, interval: 'year', name: 'Yearly' })
    expect((await changeSubscriptionPlan(payload, subscription.id, { now: midway, price: yearly.id })).at).toBe('periodEnd')
    expect(await codeOf(changeSubscriptionPlan(payload, subscription.id, { at: 'now', now: midway, price: yearly.id }))).toBe('price-mismatch')
  })

  test('refuses another currency, an inactive price and a subscription that is not active', async () => {
    const { subscription } = await active()
    const dollars = await createPrice(payload, { currency: 'USD' })
    expect(await codeOf(changeSubscriptionPlan(payload, subscription.id, { now: midway, price: dollars.id }))).toBe('price-mismatch')
    const inactive = await createPrice(payload, { active: false, amount: 3000 })
    expect(await codeOf(changeSubscriptionPlan(payload, subscription.id, { now: midway, price: inactive.id }))).toBe('price-inactive')
    await cancelSubscription(payload, subscription.id, { at: 'now' })
    const kiln = await createPrice(payload, { amount: 3000 })
    expect(await codeOf(changeSubscriptionPlan(payload, subscription.id, { now: midway, price: kiln.id }))).toBe('wrong-status')
  })
})

describe('cancelSubscription', () => {
  test('at the period end, and withdrawn with resumeSubscription', async () => {
    const { subscription } = await active()
    const canceled = await cancelSubscription(payload, subscription.id)
    expect(canceled).toMatchObject({ cancelAtPeriodEnd: true, status: 'active' })
    expect(canceled.canceledAt).toBeTruthy()

    const resumed = await resumeSubscription(payload, subscription.id)
    expect(resumed).toMatchObject({ cancelAtPeriodEnd: false, status: 'active' })
    expect(resumed.canceledAt ?? null).toBeNull()

    await cancelSubscription(payload, subscription.id)
    await runRenewals(payload, { now: new Date(subscription.currentPeriodEnd) })
    expect((await read(payload, 'subscriptions', subscription.id)).status).toBe('canceled')
    expect(await codeOf(resumeSubscription(payload, subscription.id))).toBe('wrong-status')
  })

  test('now, which also stops the retries', async () => {
    const { subscription } = await active({}, { metadata: { testRenewalOutcome: 'failed' } })
    await runRenewals(payload, { now: new Date(subscription.currentPeriodEnd) })
    expect((await read(payload, 'subscriptions', subscription.id)).status).toBe('past_due')
    const canceled = await cancelSubscription(payload, subscription.id, { at: 'now' })
    expect(canceled).toMatchObject({ status: 'canceled' })
    expect(canceled.endedAt).toBeTruthy()
    expect(canceled.dunning?.nextAttemptAt ?? null).toBeNull()
    expect(await codeOf(cancelSubscription(payload, subscription.id))).toBe('wrong-status')
  })
})

describe('getSubscriptionStatus', () => {
  test('tells whether the customer has what they pay for', async () => {
    const { subscription } = await active({}, { metadata: { testRenewalOutcome: 'failed' } })
    expect(await getSubscriptionStatus(payload, subscription.id, { now: midway })).toMatchObject({
      cancelAtPeriodEnd: false,
      currentPeriodEnd: new Date(subscription.currentPeriodEnd),
      entitled: true,
      status: 'active',
    })
    await runRenewals(payload, { now: new Date(subscription.currentPeriodEnd) })
    expect(await getSubscriptionStatus(payload, subscription.id)).toMatchObject({ entitled: true, status: 'past_due' })
    await cancelSubscription(payload, subscription.id, { at: 'now' })
    expect(await getSubscriptionStatus(payload, subscription.id)).toMatchObject({ entitled: false, status: 'canceled' })
  })
})

describe('payOpenInvoice', () => {
  test('lets the customer pay a past due subscription through a checkout page, which saves the new payment method', async () => {
    const { subscription } = await active({}, { metadata: { testRenewalOutcome: 'failed' } })
    await runRenewals(payload, { now: new Date(subscription.currentPeriodEnd) })
    const pastDue = await read(payload, 'subscriptions', subscription.id)

    const payment = await payOpenInvoice(payload, subscription.id, { redirectUrl: 'https://example.com/account' })
    expect(payment).toMatchObject({ recurring: { mode: 'first' }, status: 'pending' })
    expect(idOf(payment.invoice)).toBe(pastDue.dunning.invoice)
    expect(payment.checkoutUrl).toBeTruthy()

    await settleTestPayment(payload, { outcome: 'paid', paymentId: payment.id })
    const paid = await read(payload, 'subscriptions', subscription.id)
    expect(paid.status).toBe('active')
    expect(paid.providerIds.mandateId).not.toBe(pastDue.providerIds.mandateId)
  })

  test('refuses a subscription with nothing to pay', async () => {
    const { subscription } = await active()
    expect(await codeOf(payOpenInvoice(payload, subscription.id))).toBe('wrong-status')
  })
})
