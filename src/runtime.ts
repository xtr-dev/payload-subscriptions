import type { CollectionSlug, Config, Payload } from 'payload'

import type { SubscriptionHooks } from './config.js'

const KEY = '@xtr-dev/payload-subscriptions'

/** What the plugin's functions need to know of the configuration, kept in `config.custom`. */
export interface Runtime {
  hooks: SubscriptionHooks
  invoices: CollectionSlug
  payments: CollectionSlug
  prices: CollectionSlug
  retrySchedule: number[]
  subscriptions: CollectionSlug
  timeZone: string
  whenRetriesRunOut: 'canceled' | 'unpaid'
}

export const recordRuntime = (config: Config, runtime: Runtime): void => {
  config.custom = { ...config.custom, [KEY]: runtime }
}

/** The plugin's configuration on a running instance. Throws when the plugin is not installed. */
export const runtimeOf = (payload: Payload): Runtime => {
  const runtime = payload.config.custom?.[KEY] as Runtime | undefined
  if (!runtime) {
    throw new Error('@xtr-dev/payload-subscriptions: subscriptionsPlugin is not in the Payload config')
  }
  return runtime
}
