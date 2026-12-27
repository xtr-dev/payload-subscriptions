import type { CollectionConfig, CollectionSlug, Payload, PayloadRequest } from 'payload'

/** Who may do what with one of the plugin's collections through the API. */
export type CollectionAccess = Partial<Pick<NonNullable<CollectionConfig['access']>, 'create' | 'delete' | 'read' | 'update'>>

/** A collection of the plugin: its slug, or an object with its slug and access. */
export type CollectionOption = string | { access?: CollectionAccess; slug?: string }

import type { SubscriptionStatus } from './collections/subscriptions.js'
import type { BillingPayment, Subscription } from './types.js'

/**
 * Functions the plugin calls when a subscription changes. They run after the change is
 * committed; an error in one is logged and changes nothing.
 */
/**
 * What every hook gets besides its own arguments. Hooks run after the change is committed.
 * `req` is the request that made the change, outside its transaction, so writes and jobs
 * queued with it are stored even when the hook runs after the commit. It is `undefined` when
 * the change had no request, as in a renewal run.
 */
export interface SubscriptionHookContext {
  payload: Payload
  req?: PayloadRequest
}

export interface SubscriptionHooks {
  /** A payment of a subscription failed. `actionUrl` is where the customer can pay, when there is one. */
  onPaymentFailed?: (args: SubscriptionHookContext & { actionUrl: null | string; nextAttemptAt: Date | null; payment: BillingPayment; subscription: Subscription }) => Promise<void> | void
  /** The subscription moved to another price or quantity. */
  onPlanChange?: (args: SubscriptionHookContext & {
    at: Date
    from: { price: number | string; quantity: number }
    subscription: Subscription
    to: { price: number | string; quantity: number }
  }) => Promise<void> | void
  /** A period after the first was paid: a renewal, or a retry or a payment of an open renewal invoice. */
  onRenewal?: (args: SubscriptionHookContext & { invoice: { id: number | string }; payment: BillingPayment; subscription: Subscription }) => Promise<void> | void
  /**
   * The subscription's status changed: through any write, including the plugin's own, such as
   * a renewal run that ends a subscription canceled at the period end. Called once per change.
   */
  onStatusChange?: (args: SubscriptionHookContext & { previousStatus: SubscriptionStatus; subscription: Subscription }) => Promise<void> | void
}

/** Options of `subscriptionsPlugin`. */
export interface SubscriptionsPluginConfig {
  collections?: {
    prices?: CollectionOption
    subscriptions?: CollectionOption
  }
  /**
   * Slug of your customers collection. Adds a `customer` relationship to subscriptions. Use the
   * same collection as billing's `customerRelationSlug`.
   */
  customerCollection?: string
  /** Slug of the collection with your products or plans. Adds a `product` relationship to prices. */
  productCollection?: string
  hooks?: SubscriptionHooks
  /**
   * Days after the first failure of a renewal on which it is tried again. `[1, 3, 5, 7]` by
   * default: four retries, the last a week after the failure.
   */
  retrySchedule?: number[]
  /** What a subscription becomes when the retries run out. `'unpaid'` by default. */
  whenRetriesRunOut?: 'canceled' | 'unpaid'
  /**
   * The time zone in which periods are counted: a monthly period ends on the same day of the
   * month and the same time on the wall. `UTC` by default.
   */
  timeZone?: string
}

/** The slugs and access the plugin works with, resolved once from the options. */
export interface ResolvedConfig {
  customerCollection: CollectionSlug | null
  invoices: CollectionSlug
  payments: CollectionSlug
  prices: { access: CollectionAccess; slug: CollectionSlug }
  productCollection: CollectionSlug | null
  /** The keys of billing's payment providers. */
  providers: string[]
  subscriptions: { access: CollectionAccess; slug: CollectionSlug }
}

export const collectionOption = (option: CollectionOption | undefined, defaultSlug: string) => ({
  access: (typeof option === 'object' ? option.access : undefined) ?? {},
  slug: ((typeof option === 'string' ? option : option?.slug) ?? defaultSlug),
})
