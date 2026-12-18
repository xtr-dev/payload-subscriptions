import type { Config, Plugin } from 'payload'

/** Options of {@link subscriptionsPlugin}. None yet: the collections and jobs come in later phases. */
export type SubscriptionsPluginConfig = Record<string, never>

/**
 * Adds subscriptions to a Payload app that runs `@xtr-dev/payload-billing`. Add it to
 * `plugins` after `billingPlugin`.
 *
 * This version adds nothing yet; see docs/DESIGN.md for what the plugin will add.
 */
export const subscriptionsPlugin =
  (_options: SubscriptionsPluginConfig = {}): Plugin =>
  (config: Config): Config =>
    config
