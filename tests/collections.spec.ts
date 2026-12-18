// The prices and subscriptions collections: what they store, who may write them, and the
// fields the plugin adds to billing's payments and invoices.
import type { CollectionConfig, Config, Payload } from 'payload'

import { billingPlugin, testProvider } from '@xtr-dev/payload-billing'
import { testDatabaseAdapter } from '@xtr-dev/payload-tx/testing'
import { APIError, buildConfig, Forbidden, getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { subscriptionsPlugin } from '../src/index.js'
import { asPlugin } from '../src/write.js'

const users: CollectionConfig = { slug: 'users', auth: true, fields: [] }
const products: CollectionConfig = { slug: 'plans', fields: [{ name: 'title', type: 'text' }] }

const emptyConfig = (): Config => ({ collections: [users, products] }) as unknown as Config

const fieldNames = (config: Config, slug: string) =>
  (config.collections ?? []).find((collection) => collection.slug === slug)?.fields.map((field) => ('name' in field ? field.name : null)) ?? []

describe('the config', () => {
  test('adds prices and subscriptions, and two fields to the billing collections', () => {
    const config = subscriptionsPlugin({ productCollection: 'plans' })(billingPlugin()(emptyConfig()))
    expect(fieldNames(config, 'prices')).toEqual(expect.arrayContaining(['product', 'amount', 'currency', 'interval', 'intervalCount']))
    expect(fieldNames(config, 'subscriptions')).toEqual(expect.arrayContaining(['price', 'status', 'currentPeriodStart', 'currentPeriodEnd']))
    for (const slug of ['payments', 'invoices']) {
      expect(fieldNames(config, slug)).toEqual(expect.arrayContaining(['subscription', 'subscriptionPeriod']))
    }
  })

  test('finds renamed billing collections', () => {
    const config = subscriptionsPlugin()(billingPlugin({ collections: { invoices: 'bills', payments: 'charges' } })(emptyConfig()))
    expect(fieldNames(config, 'charges')).toContain('subscription')
    expect(fieldNames(config, 'bills')).toContain('subscription')
  })

  test('refuses to start before billing or without it', () => {
    expect(() => subscriptionsPlugin()(emptyConfig())).toThrow(/after billingPlugin/)
  })

  test('takes other slugs for its own collections', () => {
    const config = subscriptionsPlugin({ collections: { prices: 'plan-prices', subscriptions: { slug: 'memberships' } } })(billingPlugin()(emptyConfig()))
    expect(fieldNames(config, 'plan-prices')).toContain('amount')
    expect(fieldNames(config, 'memberships')).toContain('status')
  })
})

describe('with a database', () => {
  let payload: Payload
  let admin: Record<string, unknown>

  beforeAll(async () => {
    const config = await buildConfig({
      admin: { user: 'users' },
      collections: [users, products],
      db: testDatabaseAdapter({ name: 'collections' }),
      graphQL: { disable: true },
      plugins: [billingPlugin({ providers: [testProvider({ enabled: true })] }), subscriptionsPlugin({ productCollection: 'plans' })],
      secret: 'test-secret',
      typescript: { autoGenerate: false },
    })
    payload = await getPayload({ config, key: 'collections' })
    admin = { ...(await payload.create({ collection: 'users', data: { email: 'admin@example.com', password: 'test' } })), collection: 'users' }
  })

  afterAll(async () => {
    await payload?.db.destroy?.()
  })

  const createPrice = (data: Record<string, unknown> = {}) =>
    payload.create({ collection: 'prices', data: { amount: 1500, currency: 'EUR', interval: 'month', name: 'Studio plan', ...data } as never })

  const createSubscription = (price: number | string, data: Record<string, unknown> = {}) =>
    payload.create({
      collection: 'subscriptions',
      context: asPlugin(),
      data: {
        currentPeriodEnd: '2027-01-01T00:00:00.000Z',
        currentPeriodStart: '2026-12-01T00:00:00.000Z',
        customerInfo: { email: 'jane@example.com', name: 'Jane Doe' },
        price,
        provider: 'test',
        status: 'active',
        ...data,
      } as never,
    })

  const refusedOn = async (run: Promise<unknown>, path: string) => {
    const error = await run.then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(APIError)
    const errors = ((error as APIError).data as { errors?: { path: string }[] } | null)?.errors ?? []
    expect(errors.map((entry) => entry.path)).toContain(path)
  }

  describe('a price', () => {
    test('is stored with its defaults', async () => {
      const price = await createPrice()
      expect(price).toMatchObject({ active: true, amount: 1500, currency: 'EUR', interval: 'month', intervalCount: 1 })
    })

    test.each([
      ['a fractional amount', { amount: 1.5 }, 'amount'],
      ['a negative amount', { amount: -1 }, 'amount'],
      ['an unknown currency', { currency: 'EURO' }, 'currency'],
      ['an interval count of 0', { intervalCount: 0 }, 'intervalCount'],
      ['a fractional interval count', { intervalCount: 1.5 }, 'intervalCount'],
      ['negative trial days', { trialDays: -1 }, 'trialDays'],
    ])('refuses %s', async (_name, data, path) => {
      await refusedOn(createPrice(data), path)
    })

    test('stores the currency in upper case', async () => {
      expect((await createPrice({ currency: 'eur' })).currency).toBe('EUR')
    })

    test('keeps what a subscription pays once one uses it, and lets the rest change', async () => {
      const price = await createPrice()
      await payload.update({ id: price.id, collection: 'prices', data: { amount: 1600 } as never })
      await createSubscription(price.id)
      await refusedOn(payload.update({ id: price.id, collection: 'prices', data: { amount: 1700 } as never }), 'amount')
      await refusedOn(payload.update({ id: price.id, collection: 'prices', data: { interval: 'year' } as never }), 'interval')
      const renamed = await payload.update({ id: price.id, collection: 'prices', data: { active: false, name: 'Old studio plan' } as never })
      expect(renamed).toMatchObject({ active: false, amount: 1600, name: 'Old studio plan' })
    })
  })

  describe('access', () => {
    test('lets admin users read and nobody write through the API', async () => {
      const price = await createPrice()
      const subscription = await createSubscription(price.id)
      const asAdmin = { overrideAccess: false, user: admin } as const
      await expect(payload.findByID({ id: price.id, collection: 'prices', ...asAdmin })).resolves.toBeTruthy()
      await expect(payload.findByID({ id: subscription.id, collection: 'subscriptions', ...asAdmin })).resolves.toBeTruthy()
      await expect(payload.create({ collection: 'prices', data: { amount: 1, currency: 'EUR', interval: 'month', name: 'x' } as never, ...asAdmin })).rejects.toBeInstanceOf(Forbidden)
      await expect(payload.update({ id: price.id, collection: 'prices', data: { name: 'x' } as never, ...asAdmin })).rejects.toBeInstanceOf(Forbidden)
      await expect(payload.delete({ id: subscription.id, collection: 'subscriptions', ...asAdmin })).rejects.toBeInstanceOf(Forbidden)
      await expect(payload.find({ collection: 'subscriptions', overrideAccess: false })).rejects.toBeInstanceOf(Forbidden)
    })
  })

  describe('a subscription', () => {
    test('is created only by the plugin', async () => {
      const price = await createPrice()
      await refusedOn(
        payload.create({ collection: 'subscriptions', data: { customerInfo: { email: 'a@example.com', name: 'A' }, price: price.id, provider: 'test' } as never }),
        'status',
      )
    })

    test('starts incomplete with quantity 1', async () => {
      const price = await createPrice()
      const subscription = await createSubscription(price.id, { status: undefined })
      expect(subscription).toMatchObject({ cancelAtPeriodEnd: false, quantity: 1, renewalSequence: 0, status: 'incomplete' })
    })

    test('lets the host change its metadata, and nothing the plugin keeps', async () => {
      const price = await createPrice()
      const subscription = await createSubscription(price.id)
      const updated = await payload.update({ id: subscription.id, collection: 'subscriptions', data: { metadata: { note: 'vip' } } as never })
      expect(updated.metadata).toEqual({ note: 'vip' })
      await refusedOn(payload.update({ id: subscription.id, collection: 'subscriptions', data: { status: 'canceled' } as never }), 'status')
      await refusedOn(payload.update({ id: subscription.id, collection: 'subscriptions', data: { currentPeriodEnd: '2030-01-01T00:00:00.000Z' } as never }), 'currentPeriodEnd')
      // Sending the stored value back, as the admin panel does, is not a change.
      await payload.update({ id: subscription.id, collection: 'subscriptions', data: { metadata: null, status: 'active' } as never })
    })

    test('refuses a provider billing does not have', async () => {
      const price = await createPrice()
      await refusedOn(createSubscription(price.id, { provider: 'nope' }), 'provider')
    })
  })

  describe('the fields on billing collections', () => {
    test('are written only by the plugin', async () => {
      const price = await createPrice()
      const subscription = await createSubscription(price.id)
      await refusedOn(
        payload.create({ collection: 'payments', data: { amount: 100, currency: 'EUR', provider: 'test', status: 'pending', subscription: subscription.id } as never }),
        'subscription',
      )
      const payment = await payload.create({
        collection: 'payments',
        context: asPlugin(),
        data: { amount: 100, currency: 'EUR', provider: 'test', status: 'pending', subscription: subscription.id } as never,
      })
      expect(payment.subscription).toBeTruthy()
      // A payment without a subscription is created as before.
      await payload.create({ collection: 'payments', data: { amount: 100, currency: 'EUR', provider: 'test', status: 'pending' } as never })
    })
  })
})
