import type { RequestContext } from 'payload'

/**
 * The key in `req.context` that marks a write made by this plugin's own functions. The
 * fields the plugin keeps (a subscription's status and periods, the subscription a payment
 * belongs to) are refused on any other write: the admin panel, REST, GraphQL, and the host's
 * own Local API calls alike.
 */
const PLUGIN_WRITE = '@xtr-dev/payload-subscriptions:write'

/**
 * The `context` for a write by the plugin.
 *
 * @internal Used by the plugin's functions and its tests; not part of the package's API.
 */
export const asPlugin = (context: RequestContext = {}): RequestContext => ({ ...context, [PLUGIN_WRITE]: true })

/** Whether the write was made through {@link asPlugin}. */
export const isPluginWrite = (context: RequestContext | undefined): boolean => context?.[PLUGIN_WRITE] === true
