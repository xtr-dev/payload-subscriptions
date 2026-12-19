# Upgrading `@xtr-dev/payload-subscriptions`

What to do, and what behaves differently, when you move to a newer version. Newest first. The full list of changes per version is in [CHANGELOG.md](./CHANGELOG.md).

Until 1.0, minor versions (0.x) can contain breaking changes.

A schema change needs a migration on Postgres and SQLite: run `payload migrate:create`, review the file, then `payload migrate`. In development with schema push, Payload applies the change on the next start. MongoDB needs nothing unless an entry says so.

## Unreleased

### A renewal that stops partway is finished by a later run

A renewal moved the subscription to its next period before it created the invoice and the payment. When the process stopped in between, the period ran without an invoice or a payment, and no later run charged it. The claim of a renewal also opens the period's charge, and a run finishes a charge that is open for longer than 10 minutes. See [When a run stops partway](./docs/renewals.md#when-a-run-stops-partway).

Schema change. The subscriptions collection has four optional fields: `renewalCharge` (a select, with an index), `renewalChargeClaim`, `renewalChargeLease` and `renewalChargeInvoice`. Billing's invoices collection has one optional field, `subscriptionRenewal`. Existing documents keep the fields empty, which means no open charge. Create and run a migration on Postgres and SQLite.

What behaves differently:

- `changeSubscriptionPlan` throws `SubscriptionError` with the code `renewal-in-progress` while a renewal charge is open. That is a few hundred milliseconds during a renewal, or longer after a run stopped.
- A renewal whose payment was started and is not stored keeps `renewalCharge: 'unknown'` and is listed in `failed` on every run, until you mark its invoice paid or void it. Check for such subscriptions if you alert on `failed`.

This version does not find a period that a stopped run of an earlier version left without an invoice. To check for one, compare the `currentPeriodStart` of each `active` subscription with the `subscriptionPeriod.start` of its invoices.
