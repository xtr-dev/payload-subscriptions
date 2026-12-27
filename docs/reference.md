# Reference

Every export of `@xtr-dev/payload-subscriptions`. All functions run on your server and take
the Payload instance first. They check no user: call them after your own access check.

## Plugin

| Export | |
|---|---|
| `subscriptionsPlugin(options?)` | The Payload plugin. Add it after `billingPlugin`. Its options are in [Prices and subscriptions](./collections.md#options) and [Failed payments and retries](./dunning.md) |
| `RENEWAL_TASK_SLUG` | `'subscriptionRenewals'`, the slug of the job task that runs `runRenewals` |

## Functions

| Function | Arguments | Returns | Throws |
|---|---|---|---|
| `createSubscription` | `payload`, `{ price, provider, quantity?, customer?, customerInfo?, billingAddress?, redirectUrl?, metadata?, at?, req? }` | `{ subscription, invoice, payment, checkoutUrl }`. See [Start a subscription](./subscriptions.md) | `SubscriptionError` `not-found`, `price-inactive`. Billing's errors as billing throws them |
| `runRenewals` | `payload`, `{ now?, limit? }`. `limit` is 100 by default | `{ renewed, retried, ended, skipped, failed }`: subscription ids, and `{ subscriptionId, error }` for `failed`. See [Renewals](./renewals.md) | Nothing for one subscription; its error is in `failed`. A renewal charge whose payment is unknown is listed in `failed` on every run, see [When a run stops partway](./renewals.md#when-a-run-stops-partway) |
| `changeSubscriptionPlan` | `payload`, `id`, `{ price, quantity?, at?, now?, redirectUrl?, req? }` | `{ applied, at, checkoutUrl, invoice, payment, proration, subscription }`. See [Plan changes and cancellation](./managing.md) | `SubscriptionError` `not-found`, `wrong-status`, `price-inactive`, `price-mismatch`, `change-in-progress`, `renewal-in-progress` |
| `cancelSubscription` | `payload`, `id`, `{ at?, req? }`. `at` is `'periodEnd'` by default, or `'now'` | The subscription | `SubscriptionError` `not-found`, `wrong-status`, `renewal-in-progress` |
| `resumeSubscription` | `payload`, `id`, `{ req? }` | The subscription | `SubscriptionError` `not-found`, `wrong-status`, `renewal-in-progress` |
| `getSubscriptionStatus` | `payload`, `id`, `{ req? }` | `{ status, entitled, currentPeriodEnd, cancelAtPeriodEnd }`. `entitled` is `true` for `trialing`, `active` and `past_due`, see [Status and access](./collections.md#status-and-access) | `SubscriptionError` `not-found` |
| `payOpenInvoice` | `payload`, `id`, `{ redirectUrl?, req? }` | The billing payment. With Mollie and the test provider, send the customer to its `checkoutUrl`. A Stripe payment has none: confirm it with the client secret of billing's `getStripeClientSecret`. See [Replace a failed payment method](./managing.md#replace-a-failed-payment-method) | `SubscriptionError` `not-found`, `wrong-status` |
| `prorate` | `{ from, to, period, currency, at?, unit?, timeZone?, rounding?, locale? }` | `Proration`. See [Proration](./proration.md) | `ProrationError` |
| `periodEnd` | `anchor`, `{ interval, intervalCount }`, `n`, `timeZone?` | The end of the `n`th period counted from `anchor`, as a `Date`. `timeZone` is `'UTC'` by default | Nothing |

## Errors

| Export | |
|---|---|
| `SubscriptionError` | An `Error` with a `code`. The codes are listed in [Plan changes and cancellation](./managing.md#errors) |
| `ProrationError` | An `Error` with a `code`: `currency-mismatch`, `invalid-input`, `period-ended` or `period-not-started` |

## Types

| Type | |
|---|---|
| `SubscriptionsPluginConfig` | The options of `subscriptionsPlugin` |
| `SubscriptionHooks` | `onStatusChange`, `onRenewal`, `onPaymentFailed`, `onPlanChange`. See [Failed payments and retries](./dunning.md#hooks) |
| `SubscriptionHookContext` | `{ payload, req? }`, the arguments every hook gets besides its own. See [Hooks](./dunning.md#hooks) |
| `CollectionOption`, `CollectionAccess` | The `collections.prices` and `collections.subscriptions` options |
| `Subscription`, `Price`, `BillingPayment` | The documents as the functions return them |
| `SubscriptionStatus` | `'incomplete'`, `'trialing'`, `'active'`, `'past_due'`, `'unpaid'` or `'canceled'` |
| `CreateSubscriptionArgs`, `CreateSubscriptionResult` | `createSubscription` |
| `RunRenewalsOptions`, `RunRenewalsResult` | `runRenewals` |
| `ChangeSubscriptionPlanOptions`, `ChangeSubscriptionPlanResult`, `CancelSubscriptionOptions`, `SubscriptionStatusResult` | The functions of the same name |
| `ProrateArgs`, `Proration`, `ProrationLine`, `ProrationPrice`, `ProrationRounding`, `ProrationUnit` | `prorate` |
| `PeriodLength` | `{ interval, intervalCount }` for `periodEnd` |
