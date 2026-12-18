import type { Config, Field } from 'payload'

import { getBillingCollections } from '@xtr-dev/payload-billing'

import type { ResolvedConfig, SubscriptionsPluginConfig } from './config.js'

import { addSubscriptionFields } from './collections/billingFields.js'
import { createPricesCollection } from './collections/prices.js'
import { createSubscriptionsCollection } from './collections/subscriptions.js'
import { collectionOption } from './config.js'
import { onPaymentChange } from './events.js'
import { recordRuntime } from './runtime.js'

/** The keys of the providers billing registered, read from the options of the payments' `provider` field. */
const providerKeys = (config: Config, paymentsSlug: string): string[] => {
  const field = config.collections?.find((collection) => collection.slug === paymentsSlug)?.fields.find(
    (candidate): candidate is Extract<Field, { name: string }> => 'name' in candidate && candidate.name === 'provider',
  )
  const options = field && 'options' in field && Array.isArray(field.options) ? field.options : []
  return options.map((option) => (typeof option === 'string' ? option : String(option.value)))
}

/**
 * Adds subscriptions to a Payload app that runs `@xtr-dev/payload-billing`. Add it to
 * `plugins` after `billingPlugin`: it adds fields to billing's payments and invoices.
 */
export const subscriptionsPlugin =
  (options: SubscriptionsPluginConfig = {}) =>
  (config: Config): Config => {
    const billing = typeof getBillingCollections === 'function' ? getBillingCollections(config) : null
    if (!billing) {
      throw new Error(
        '@xtr-dev/payload-subscriptions: add subscriptionsPlugin after billingPlugin in `plugins`, with a version of @xtr-dev/payload-billing that has getBillingCollections',
      )
    }
    const resolved: ResolvedConfig = {
      customerCollection: (options.customerCollection ?? null),
      invoices: billing.invoices,
      payments: billing.payments,
      prices: collectionOption(options.collections?.prices, 'prices'),
      productCollection: (options.productCollection ?? null),
      providers: providerKeys(config, billing.payments),
      subscriptions: collectionOption(options.collections?.subscriptions, 'subscriptions'),
    }

    config.collections = [
      ...(config.collections ?? []).map((collection) =>
        collection.slug === billing.payments
          ? addSubscriptionFields(collection, resolved.subscriptions.slug, onPaymentChange)
          : collection.slug === billing.invoices
            ? addSubscriptionFields(collection, resolved.subscriptions.slug)
            : collection,
      ),
      createPricesCollection(resolved),
      createSubscriptionsCollection(resolved),
    ]
    recordRuntime(config, {
      invoices: billing.invoices,
      payments: billing.payments,
      prices: resolved.prices.slug,
      subscriptions: resolved.subscriptions.slug,
      timeZone: options.timeZone ?? 'UTC',
    })
    return config
  }
