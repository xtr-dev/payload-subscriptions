import type { CollectionConfig, CollectionSlug } from 'payload'

/** Who may do what with one of the plugin's collections through the API. */
export type CollectionAccess = Partial<Pick<NonNullable<CollectionConfig['access']>, 'create' | 'delete' | 'read' | 'update'>>

/** A collection of the plugin: its slug, or an object with its slug and access. */
export type CollectionOption = string | { access?: CollectionAccess; slug?: string }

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
