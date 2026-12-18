// The quick start of README.md, run as written there: after the plugin config, the code below
// is the README's example between its markers.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { createSubscription, runRenewals } from '../src/index.js'
import { startApp } from './helpers/app.js'

let payload: Payload

beforeAll(async () => {
  payload = await startApp('readme')
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

test('the README quick start runs and prints what the README shows', async () => {
  const lines: unknown[][] = []
  const log = (...args: unknown[]) => lines.push(args)

  // README start
  const price = await payload.create({
    collection: 'prices',
    data: { name: 'Studio plan', amount: 1500, currency: 'EUR', interval: 'month', taxRate: 21 },
  })

  const { subscription, payment } = await createSubscription(payload, {
    price: price.id,
    provider: 'test',
    customerInfo: { name: 'Ada Lovelace', email: 'ada@example.com' },
    billingAddress: { line1: 'Keizersgracht 1', city: 'Amsterdam', postalCode: '1015 CJ', country: 'NL' },
    at: new Date('2027-01-15T09:00:00Z'),
  })
  log(subscription.status) // incomplete, until the customer pays at payment.checkoutUrl

  // In a test, pay without the checkout page
  await settleTestPayment(payload, { paymentId: payment!.id, outcome: 'paid' })

  const result = await runRenewals(payload, { now: new Date('2027-02-15T09:00:00Z') })
  log(result.renewed.length)
  // README end

  const renewed = await payload.findByID({ id: subscription.id, collection: 'subscriptions', depth: 0 })
  log(renewed.status, renewed.currentPeriodEnd)
  expect(lines).toEqual([['incomplete'], [1], ['active', '2027-03-15T09:00:00.000Z']])
})
