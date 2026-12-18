// whenRetriesRunOut: 'canceled'. A spec file of its own: the oldest supported Payload ignores
// getPayload's key and keeps one instance per process, and these tests need other plugin options.
import type { Payload } from 'payload'

import { settleTestPayment } from '@xtr-dev/payload-billing'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { createSubscription, runRenewals } from '../src/index.js'
import { createPrice, customer, read, startApp } from './helpers/app.js'

let payload: Payload

beforeAll(async () => {
  payload = await startApp('dunning-cancel', { retrySchedule: [2], whenRetriesRunOut: 'canceled' })
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

test('a subscription can end when the retries run out', async () => {
  const price = await createPrice(payload)
  const created = await createSubscription(payload, {
    ...customer,
    at: new Date('2027-01-31T10:00:00.000Z'),
    metadata: { testRenewalOutcome: 'failed' },
    price: price.id,
    provider: 'test',
  })
  await settleTestPayment(payload, { outcome: 'paid', paymentId: created.payment!.id })
  await runRenewals(payload, { now: new Date('2027-02-28T10:00:00.000Z') })
  await runRenewals(payload, { now: new Date('2027-03-02T10:00:00.000Z') })

  const ended = await read(payload, 'subscriptions', created.subscription.id)
  expect(ended.status).toBe('canceled')
  expect(ended.endedAt).toBeTruthy()
  expect((await read(payload, 'invoices', ended.dunning.invoice)).status).toBe('uncollectible')
})
