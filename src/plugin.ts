import type { Config, Field } from 'payload'

import { getBillingCollections } from '@xtr-dev/payload-billing'

import type { ResolvedConfig, SubscriptionsPluginConfig } from './config.js'

import { addSubscriptionFields } from './collections/billingFields.js'
import { createPricesCollection } from './collections/prices.js'
import { createSubscriptionsCollection } from './collections/subscriptions.js'
import { collectionOption } from './config.js'
import { onPaymentChange } from './events.js'
import { runRenewals } from './functions/renewals.js'
import { recordRuntime } from './runtime.js'

/** The slug of the job task that runs {@link runRenewals}. */
export const RENEWAL_TASK_SLUG = 'subscriptionRenewals'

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
    // A job task that runs the renewals, for hosts that use Payload's job queue. The host
    // schedules it (see docs/renewals.md); the plugin queues nothing by itself.
    config.jobs = {
      ...config.jobs,
      tasks: [
        ...(config.jobs?.tasks ?? []),
        {
          slug: RENEWAL_TASK_SLUG,
          handler: async ({ req }) => {
            const result = await runRenewals(req.payload)
            return { output: { ended: result.ended.length, failed: result.failed.length, renewed: result.renewed.length } }
          },
          label: 'Renew subscriptions',
          outputSchema: [
            { name: 'renewed', type: 'number' },
            { name: 'ended', type: 'number' },
            { name: 'failed', type: 'number' },
          ],
          retries: 0,
        },
      ],
    }

    recordRuntime(config, {
      invoices: billing.invoices,
      payments: billing.payments,
      prices: resolved.prices.slug,
      subscriptions: resolved.subscriptions.slug,
      timeZone: options.timeZone ?? 'UTC',
    })
    return config
  }
