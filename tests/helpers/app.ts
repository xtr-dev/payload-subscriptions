// A Payload app with billing (the test provider, or the providers given) and this plugin, on
// the database of the run.
import type { CollectionConfig, Payload } from 'payload'

import { billingPlugin, testProvider } from '@xtr-dev/payload-billing'
import { testDatabaseAdapter } from '@xtr-dev/payload-tx/testing'
import { buildConfig, getPayload } from 'payload'

import type { SubscriptionsPluginConfig } from '../../src/index.js'

import { subscriptionsPlugin } from '../../src/index.js'

const users: CollectionConfig = { slug: 'users', auth: true, fields: [] }

export const startApp = async (
  name: string,
  options: SubscriptionsPluginConfig = {},
  providers: NonNullable<Parameters<typeof billingPlugin>[0]>['providers'] = [testProvider({ enabled: true })],
): Promise<Payload> => {
  const config = await buildConfig({
    admin: { user: 'users' },
    collections: [users],
    db: testDatabaseAdapter({ name }),
    graphQL: { disable: true },
    plugins: [billingPlugin({ providers }), subscriptionsPlugin(options)],
    secret: 'test-secret',
    typescript: { autoGenerate: false },
  })
  return getPayload({ config, key: name })
}

export const customer = {
  billingAddress: { city: 'Example City', country: 'NL', line1: '1 Example Street', postalCode: '1234AB' },
  customerInfo: { email: 'jane@example.com', name: 'Jane Doe' },
}

export const createPrice = (payload: Payload, data: Record<string, unknown> = {}) =>
  payload.create({
    collection: 'prices',
    data: { amount: 1500, currency: 'EUR', interval: 'month', name: 'Studio plan', taxRate: 21, ...data } as never,
  }) as unknown as Promise<{ id: number | string } & Record<string, unknown>>

export const read = async (payload: Payload, collection: string, id: unknown) =>
  (await payload.findByID({ id: id as string, collection: collection as 'users', depth: 0 })) as unknown as Record<string, any>
