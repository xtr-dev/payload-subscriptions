// How the host of the upgrade test adds the plugin to its Payload config. Both the old
// version and the build load this file, so it uses only what both export.
//
// The host bills through @xtr-dev/payload-billing with its test provider, which settles
// payments without a network and saves a payment method for renewals. The migrations mode
// runs with NODE_ENV=production, where billing refuses the test provider unless
// `allowInProduction` is set; this host only ever handles test payments.
import { billingPlugin, testProvider } from '@xtr-dev/payload-billing'
import { subscriptionsPlugin } from '@xtr-dev/payload-subscriptions'

export default () => ({
  plugins: [billingPlugin({ providers: [testProvider({ allowInProduction: true, enabled: true })] }), subscriptionsPlugin()],
})
