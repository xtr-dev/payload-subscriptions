// Runs with the build installed, on the database the old version filled. It runs twice;
// the second time (`run` is 2) it only reads.
import assert from 'node:assert/strict'

import { getSubscriptionStatus, runRenewals } from '@xtr-dev/payload-subscriptions'

import { DATES } from './seed.mjs'
import { assertSnapshotUnchanged } from './shared.mjs'

const invoicesOf = async (payload, subscription) =>
  (await payload.find({ collection: 'invoices', depth: 0, pagination: false, sort: 'createdAt', where: { subscription: { equals: subscription } } })).docs

export default async ({ payload, run, state }) => {
  const { creditInvoice, kiln, subscription } = state.ids

  if (run !== 1) {
    // The renewal of the first run is the only change since the seed.
    const renewed = await payload.findByID({ id: subscription, collection: 'subscriptions', depth: 0 })
    assert.equal(renewed.periodNumber, 3)
    assert.equal((await invoicesOf(payload, subscription)).length, state.invoiceCount)
    return
  }

  // Every price, subscription, invoice and payment of the old version reads as that version
  // read it.
  const count = await assertSnapshotUnchanged(payload, state.snapshot)
  console.log(`${count} documents of the old version read the same with the build`)

  // The invoice of the upgrade still holds its charge and its credit line.
  const upgradeInvoice = await payload.findByID({ id: creditInvoice, collection: 'invoices', depth: 0 })
  assert.equal(upgradeInvoice.items.length, 2)
  assert.ok(upgradeInvoice.items[0].unitAmount > 0)
  assert.ok(upgradeInvoice.items[1].unitAmount < 0)
  assert.match(upgradeInvoice.items[1].description, /^Credit for unused time on Studio plan/)

  // The build reads the subscription the old version renewed and changed.
  const status = await getSubscriptionStatus(payload, subscription)
  assert.deepEqual(status, { cancelAtPeriodEnd: false, currentPeriodEnd: DATES.secondRenewal, entitled: true, status: 'active' })
  const current = await payload.findByID({ id: subscription, collection: 'subscriptions', depth: 0 })
  assert.equal(String(current.price), String(kiln))
  assert.equal(current.periodNumber, 2)

  // The build renews the period the old version started, through the payment method the
  // old version saved, on the Kiln price.
  // A subscription of the old version has no open renewal charge.
  assert.equal(current.renewalCharge ?? null, null)

  const before = await invoicesOf(payload, subscription)
  const result = await runRenewals(payload, { now: DATES.secondRenewal })
  assert.ok(result.renewed.map(String).includes(String(subscription)), `not renewed: ${JSON.stringify(result)}`)
  const renewed = await payload.findByID({ id: subscription, collection: 'subscriptions', depth: 0 })
  assert.equal(renewed.periodNumber, 3)
  assert.equal(renewed.status, 'active')
  assert.equal(new Date(renewed.currentPeriodStart).toISOString(), DATES.secondRenewal.toISOString())
  const after = await invoicesOf(payload, subscription)
  assert.equal(after.length, before.length + 1)
  const invoice = after.at(-1)
  assert.equal(invoice.status, 'paid')
  assert.equal(invoice.subtotal, 3000)
  // The renewal closed its charge, and its invoice carries the claim it was created for.
  assert.equal(renewed.renewalCharge ?? null, null)
  assert.equal(invoice.subscriptionRenewal, renewed.renewalSequence)
  state.invoiceCount = after.length
}
