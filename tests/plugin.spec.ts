// The plugin starts next to billing on every database the tests run on.
import type { Payload } from 'payload'

import { billingPlugin, testProvider } from '@xtr-dev/payload-billing'
import { testDatabaseAdapter } from '@xtr-dev/payload-tx/testing'
import { buildConfig, getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { subscriptionsPlugin } from '../src/index.js'

let payload: Payload

beforeAll(async () => {
  const config = await buildConfig({
    collections: [],
    db: testDatabaseAdapter({ name: 'plugin' }),
    graphQL: { disable: true },
    plugins: [billingPlugin({ providers: [testProvider({ enabled: true })] }), subscriptionsPlugin()],
    secret: 'test-secret',
    typescript: { autoGenerate: false },
  })
  payload = await getPayload({ config, key: 'plugin' })
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('subscriptionsPlugin', () => {
  test('starts after billing and leaves its collections in place', () => {
    expect(payload.collections.payments).toBeDefined()
    expect(payload.collections.invoices).toBeDefined()
  })
})
