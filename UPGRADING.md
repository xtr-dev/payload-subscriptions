# Upgrading `@xtr-dev/payload-subscriptions`

What to do, and what behaves differently, when you move to a newer version. Newest first. The full list of changes per version is in [CHANGELOG.md](./CHANGELOG.md).

Until 1.0, minor versions (0.x) can contain breaking changes.

A schema change needs a migration on Postgres and SQLite: run `payload migrate:create`, review the file, then `payload migrate`. In development with schema push, Payload applies the change on the next start. MongoDB needs nothing unless an entry says so.

## Unreleased

### onStatusChange also fires when a renewal run ends a subscription

A renewal run that ends a subscription canceled at the period end changes its status to `canceled`. `onStatusChange` is called for that change, once, with `previousStatus` `active` or `trialing`. If you worked around the missing call, for example with an `afterChange` hook of your own on the subscriptions collection, remove the workaround, or the host acts twice.

### Hooks get `payload` and `req`

Every hook in `hooks` also gets `payload` and `req`. `req` is the request that made the change, outside its transaction, or `undefined` for a change by a renewal run. The other arguments are unchanged. See [Hooks](./docs/dunning.md#hooks).

### A failed first payment voids the first invoice, and a late payment is refunded

When the first payment fails or is canceled, the first invoice becomes `void` as well as the subscription `canceled`. Invoices of subscriptions that ended this way before you upgrade stay `open`; void them yourself if you show invoices to customers.

A payment that succeeds for a `canceled` subscription is refunded in full through billing's `refundPayment`, with the idempotency key `subscription-late-payment-<payment id>`. Earlier versions kept the money and changed nothing. If you refund such payments yourself, stop, or check for an existing refund of the payment first. With Stripe the refund fails and is logged as an error: refund in Stripe's dashboard. See [A payment that succeeds after the subscription ended](./docs/subscriptions.md#a-payment-that-succeeds-after-the-subscription-ended).

## 0.2.0

### A renewal that stops partway is finished by a later run

A renewal moved the subscription to its next period before it created the invoice and the payment. When the process stopped in between, the period ran without an invoice or a payment, and no later run charged it. The claim of a renewal also opens the period's charge, and a run finishes a charge that is open for longer than 10 minutes. See [When a run stops partway](./docs/renewals.md#when-a-run-stops-partway).

Schema change. The subscriptions collection has four optional fields: `renewalCharge` (a select, with an index), `renewalChargeClaim`, `renewalChargeLease` and `renewalChargeInvoice`. Billing's invoices collection has one optional field, `subscriptionRenewal`. Existing documents keep the fields empty, which means no open charge. Create and run a migration on Postgres and SQLite.

What behaves differently:

- `changeSubscriptionPlan` throws `SubscriptionError` with the code `renewal-in-progress` while a renewal charge is open. That is a few hundred milliseconds during a renewal, or longer after a run stopped.
- A renewal whose payment was started and is not stored keeps `renewalCharge: 'unknown'` and is listed in `failed` on every run, until you mark its invoice paid or void it. Check for such subscriptions if you alert on `failed`.

This version does not find a period that a stopped run of an earlier version left without an invoice. To check for one, compare the `currentPeriodStart` of each `active` subscription with the `subscriptionPeriod.start` of its invoices.
