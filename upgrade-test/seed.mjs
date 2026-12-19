// Runs with the old version installed: a subscription on a monthly price that paid its
// first period, renewed into a second one, and moved to a dearer price halfway through it.
// The upgrade leaves an invoice with a charge line and a credit line for the unused time.
// Every document is recorded as the old version reads it.
import { settleTestPayment } from '@xtr-dev/payload-billing'
import { changeSubscriptionPlan, createSubscription, runRenewals } from '@xtr-dev/payload-subscriptions'

import { snapshotOf } from './shared.mjs'

export const COLLECTIONS = ['prices', 'subscriptions', 'invoices', 'payments']

// Fixed dates, so that periods and proration come out the same on every run.
export const DATES = {
  // The subscription starts, and pays its first month.
  start: new Date('2026-12-01T00:00:00.000Z'),
  // The first period ends and is renewed.
  firstRenewal: new Date('2027-01-01T00:00:00.000Z'),
  // Halfway through the second period, the subscription moves to the dearer price.
  upgrade: new Date('2027-01-18T00:00:00.000Z'),
  // The second period ends; the build renews it.
  secondRenewal: new Date('2027-02-01T00:00:00.000Z'),
}

const customer = {
  billingAddress: { city: 'Example City', country: 'NL', line1: '1 Example Street', postalCode: '1234AB' },
  customerInfo: { email: 'jane@example.com', name: 'Jane Doe' },
}

export default async ({ payload, state }) => {
  const studio = await payload.create({
    collection: 'prices',
    data: { amount: 1500, currency: 'EUR', interval: 'month', name: 'Studio plan', taxRate: 21 },
  })
  const kiln = await payload.create({
    collection: 'prices',
    data: { amount: 3000, currency: 'EUR', interval: 'month', name: 'Kiln plan', taxRate: 21 },
  })

  const created = await createSubscription(payload, { ...customer, at: DATES.start, price: studio.id, provider: 'test' })
  await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment.id })
  const subscriptionId = created.subscription.id

  const renewal = await runRenewals(payload, { now: DATES.firstRenewal })
  if (!renewal.renewed.map(String).includes(String(subscriptionId))) {
    throw new Error(`The old version did not renew the subscription: ${JSON.stringify(renewal)}`)
  }

  const change = await changeSubscriptionPlan(payload, subscriptionId, { now: DATES.upgrade, price: kiln.id })
  if (!change.applied || !change.invoice) {
    throw new Error(`The old version did not apply the upgrade: ${JSON.stringify(change)}`)
  }
  const invoice = await payload.findByID({ id: change.invoice.id, collection: 'invoices', depth: 0 })
  const amounts = invoice.items.map((item) => item.unitAmount)
  if (amounts.length !== 2 || !(amounts[0] > 0) || !(amounts[1] < 0)) {
    throw new Error(`The upgrade invoice should hold a charge and a credit line, and holds ${JSON.stringify(invoice.items)}`)
  }

  const subscription = await payload.findByID({ id: subscriptionId, collection: 'subscriptions', depth: 0 })
  if (subscription.periodNumber !== 2 || String(subscription.price) !== String(kiln.id)) {
    throw new Error(`The subscription should be in its second period on the Kiln plan: ${JSON.stringify(subscription)}`)
  }

  state.ids = { creditInvoice: invoice.id, kiln: kiln.id, studio: studio.id, subscription: subscriptionId }
  state.snapshot = await snapshotOf(payload, COLLECTIONS)
  console.log(`Seeded ${COLLECTIONS.map((collection) => `${state.snapshot[collection].length} ${collection}`).join(', ')}`)
}
