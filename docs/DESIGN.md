# Design: subscriptions and recurring billing

> [!IMPORTANT]
> This page is the proposal written on 18 December 2026, before the plugin was built. It is kept
> for maintainers and is not updated. It does not describe version 0.1.1 or later. For what the
> plugin does, read the [README](https://github.com/xtr-dev/payload-subscriptions/blob/main/README.md),
> [Renewals](./renewals.md) and the [reference](./reference.md).

What shipped differently from this proposal:

- There is no `updatePaymentMethod`. A customer replaces a payment method that failed by paying
  the open invoice with `payOpenInvoice`. Replacing the payment method of a subscription that is
  paid up is not supported.
- There is no stored `creditBalance`. A downgrade now returns the unused credit in
  `result.proration.creditLeft`, and refunding or keeping it is up to the host.
- The renewal claim does not share a transaction with the invoice. `runRenewals` raises
  `renewalSequence` and moves the period in one atomic update, which is committed on its own
  before the invoice and payment are created. See [Renewals](./renewals.md).
- `getSubscriptionStatus` returns `entitled`, `status`, `currentPeriodEnd` and
  `cancelAtPeriodEnd`. It does not return the pending change or the next charge.

The rest of the page is the proposal as it was written. The choices marked **Decision** were
open when it was written, and each lists the options and a recommendation.

## Why

Today the plugin takes one-off payments. A host that sells memberships, such as
[Kiln](https://kiln.xtr.dev/membership), keeps its own plan, its own period end and asks for a
new one-off payment every period. That works, but every host writes the same renewal code, and
none of them can charge a card or a direct debit without the customer coming back to pay.

This design adds subscriptions: a customer agrees once, and the plugin collects each period
through the provider, records each collection as a payment and an invoice, and tells the host
when the subscription changes.

## Goals

- One subscription model for the test provider, Mollie and Stripe.
- Every period that is charged gets a payment and an invoice in the existing collections, with
  the existing invoice numbers and tax.
- Renewals are driven by the provider's webhooks and a scheduled sweep, never by a browser.
- Failed renewals are retried on a schedule (dunning), and a subscription that cannot be
  collected ends in a defined state.
- A plan change can take effect at once with proration, or at the end of the period.
- The same safety as payments today: no API writes by default, idempotent webhooks, no double
  charges when two requests or two servers race.

## Non-goals

- Usage-based or metered billing.
- Quantities per seat that change during a period (a quantity is fixed per period).
- Coupons with their own lifetime. A discount is a field on the price or on the subscription.
- Tax decisions. The host still says which rate applies, as it does for invoices today.
- Emails. The host sends them from the hooks.
- Stripe Checkout sessions and Stripe's customer portal. Card updates use the same flows as
  payments today.
- Moving existing provider subscriptions that were created outside the plugin. A later import
  step could do this, but not the first version.

## Where it lives

Decided by the owner: a companion package, `@xtr-dev/payload-subscriptions`, in its own
repository. It depends on `@xtr-dev/payload-billing` through a peer range (`>=0.20.0 <1`) and uses
billing's payments, invoices, refunds, providers and `@xtr-dev/payload-tx`.

Billing keeps its positioning: one-off payments and invoices. Its README keeps "does not do
subscriptions or recurring billing", with a link to this package. Billing gets a "Works with"
entry for this package once it is released.

Billing does not depend on this package, and a host that does not install it sees no change.
Anything this package needs from billing goes into billing as a small, generic pull request,
described under [What billing must offer](#what-billing-must-offer).

The plugin is added after `billingPlugin` in the host's `plugins` array, because it adds fields
and hooks to billing's collections. It refuses to start, with an error that says so, when
billing is missing or comes later.

### Proration lives here

The proration calculation is in this package, not in billing. It is about plans and periods,
and billing has neither: a billing invoice does not know what a period is. A host that changes a
plan without subscriptions (Kiln today) can still import `prorate` from this package; it needs no
database and no plugin.

Billing gets the one generic thing proration needs from it: an invoice line can be a credit, see
decision 4.

### What billing must offer

Each item is a separate billing pull request, small and generic, with its own tests. None of them
mention subscriptions in billing's code or docs.

1. **The resolved collection slugs and the plugin's config**, exported as a function (today
   `billing(payload)` exists internally in `src/refunds.ts`). A companion needs them to add
   fields to the right collections.
2. **Credit lines on invoices** (decision 4): a line with a negative amount.
3. **Provider methods for saved payment methods**, optional on `PaymentProvider`:
   - `createCustomer(payload, customer)` returns the provider's customer id;
   - a payment created with `recurring: { mode: 'first' | 'renewal', customerId, mandateId? }`
     asks the customer to agree to later charges (`first`) or charges without the customer
     (`renewal`). Mollie: `sequenceType`. Stripe: `setup_future_usage` and `off_session`. Test
     provider: a stored scenario;
   - `setupPaymentMethod(payload, args)` for a card update without a charge, returning a
     checkout URL;
   - `getMandate(payload, args)` returns whether a saved method can still be charged.
   A provider without them cannot be used for subscriptions; the companion refuses such a
   subscription with a clear error.
4. **A field on payments that says what a payment saved**: the customer id and the mandate or
   payment method id, set by the provider when the payment succeeds.
5. **The transaction and link helpers it already uses** (`payload-tx` is already public; the
   counted-relationship helper of `src/utils/sequence.ts` would be exported if the renewal
   claim needs it).

No billing webhook changes are needed. Renewals are ordinary billing payments, so their
webhooks already arrive at billing. This package adds an `afterChange` hook to billing's
payments collection and reacts there.

### Ecommerce later

`@xtr-dev/payload-ecommerce` is not touched now. Kiln's memberships do not go through its cart.
A later, optional integration could:

- mark an ecommerce product as a subscription product by linking it to a price of this package;
- at checkout, start a subscription for such a line instead of a one-off charge. A cart with
  subscription lines and one-off lines would be charged as one `first` payment, and the
  subscription starts when it succeeds;
- live in this package as an opt-in helper, or as a recipe in the docs. Ecommerce would only
  need a hook to hand a paid order line over, which it may already offer.

## Decision 1: who owns plans and prices

**Option A: host-owned products, prices in this package.** The host keeps its plans in its own
collection (Kiln: membership plans). This package adds a `prices` collection: amount, currency,
interval, tax rate or category, and a relationship to the host's product document. Stripe
Prices are created from it.

**Option B: this package owns plans and prices.** It adds `plans` and `prices`. The host links
its content to a plan.

**Option C: no price collection.** A subscription stores its amount, currency and interval
itself.

**Recommendation: A.** Hosts already have a product, a page and a description for a plan; a
second plan collection would duplicate it. A `prices` collection is still needed: Stripe needs a
price object, a price change must not change running subscriptions silently, and a price is the
unit that plan changes compare. The host product is a relationship whose collection the host
names in the plugin option, the same way `customerRelationSlug` works today.

## Collections

### `prices` (new)

| Field | |
|---|---|
| `product` | Relationship to the host's product collection (option `subscriptions.productCollection`) |
| `amount` | Whole minor units, as every amount in billing |
| `currency` | ISO 4217, checked like payments |
| `interval` | `day`, `week`, `month` or `year` |
| `intervalCount` | Whole number from 1. A quarterly price is `month` with 3 |
| `trialDays` | Optional. Days before the first charge |
| `taxRate` / `taxCategory` | As on invoice lines |
| `pricesIncludeTax` | As on invoices |
| `active` | An inactive price takes no new subscriptions; running ones keep it |
| `providerIds` | Per provider, the provider's own object, for example the Stripe price id |

A price is never changed once a subscription uses it. The amount, currency and interval are
refused on update then, with a 400. A new price is a new document.

### `subscriptions` (new)

| Field | |
|---|---|
| `customer` | The customer relationship (`customerRelationSlug`) or `customerInfo`, as on invoices |
| `price` | The current price |
| `quantity` | Whole number from 1, fixed per period |
| `provider` | `test`, `mollie` or `stripe` |
| `status` | See below |
| `currentPeriodStart` / `currentPeriodEnd` | The period that is paid or being collected |
| `trialEnd` | When the trial ends, if there is one |
| `cancelAtPeriodEnd` | When `true`, no renewal is charged and the subscription ends at `currentPeriodEnd` |
| `canceledAt` / `endedAt` | When cancellation was asked and when it took effect |
| `pausedAt` / `resumesAt` | See [Pause](#pause) |
| `pendingChange` | A plan change that takes effect at the period end: the new price and quantity |
| `dunning` | Dunning state: attempt count, next attempt, last failure, the open invoice |
| `renewalSequence` | Raised by every renewal and plan change |
| `providerIds` | Customer, mandate or payment method, and provider subscription where one exists |
| `metadata` | For the host |

This package adds a `subscription` relationship and a `subscriptionPeriod` group (start and end) to
billing's payments and invoices, so the host can list what a subscription has charged.

### Statuses

| Status | Meaning |
|---|---|
| `incomplete` | Created, first payment not paid yet. Expires like a pending payment |
| `trialing` | In a trial, no charge yet. A payment method may or may not be on file |
| `active` | The current period is paid |
| `past_due` | A renewal failed, retries are running. Access is the host's choice |
| `paused` | No charges, period does not run |
| `canceled` | Ended. Final |
| `unpaid` | Retries ran out. Not ended, no further charges, waits for the customer to pay or the host to cancel |

Only the plugin moves a subscription between statuses, through functions and webhooks. A status
written through the API is refused, as with payments today.

## Provider mapping

The plugin's model is the same for all providers. What differs is who decides when to charge.

**Decision 2: who drives renewals for Stripe.**

- **Option A: the plugin drives every provider.** The plugin's renewal job charges an off-session
  PaymentIntent on the saved payment method at the period end, for Stripe as for Mollie. No
  Stripe Subscription object exists.
- **Option B: Stripe drives Stripe.** A Stripe Subscription is created, Stripe charges and sends
  `invoice.paid` and `invoice.payment_failed`, and the plugin mirrors them.

**Recommendation: A.** One renewal path for all providers, invoices numbered and taxed by
billing (Stripe Subscriptions create Stripe invoices with their own numbers and tax, which
would then exist twice), and plan changes calculated by one proration function. The cost is
that the plugin carries the dunning schedule itself, which it needs for Mollie anyway, and that
Strong Customer Authentication on a renewal needs the customer to come back. That is handled
below. With option A, `prices.providerIds` is not needed for Stripe and is kept only for a
later option B.

### Test provider

- First payment through the existing checkout page, with a "save for renewals" step.
- Renewals are charged by the renewal job without a page. The outcome follows a scenario stored
  on the subscription: succeed, fail once then succeed, fail always, require action.
- A "update card" page that clears a failure scenario, so a host can test card updates.
- Functions for tests: move a subscription's clock forward, and run the renewal job now.

### Mollie

- The first payment is a Mollie payment with `sequenceType: 'first'` and a Mollie customer.
  It creates a mandate.
- A renewal is a Mollie payment with `sequenceType: 'recurring'`, the customer and the mandate,
  created by the renewal job. Mollie Subscriptions are not used, for the same reason as Stripe
  option A: one path, billing's invoices.
- A failed renewal arrives through the payment webhook that exists today.
- A card or mandate update is a new `first` payment of a small amount (Mollie's recommendation
  is 0.01 or the next period's amount). Recommended: the next period's amount, so no refund is
  needed.
- SEPA direct debit renewals stay `pending` for days. The subscription stays `active` while a
  renewal is pending, and becomes `past_due` only on failure.

### Stripe

- A Stripe Customer per billing customer, stored on the subscription.
- The first payment is a PaymentIntent with `setup_future_usage: 'off_session'`. A trial
  without a charge uses a SetupIntent.
- A renewal is a PaymentIntent with `off_session: true, confirm: true` on the saved payment
  method, created by the renewal job.
- `requires_action` (the bank asks for authentication) puts the subscription in `past_due`
  and calls the host's hook with a link the customer must open. The payment's page is the same
  page the host uses for first payments.
- A card update is a SetupIntent. The new payment method replaces the old one on the
  subscription.

## Renewals

A renewal job runs on Payload's job queue, like the payment expiry and refund sweeps today. The
host schedules it (recommended: every 15 minutes) or calls `runRenewals(payload)` itself.

For each subscription whose `currentPeriodEnd` has passed and that is `active` or `trialing`:

1. If `cancelAtPeriodEnd`: set `canceled` and `endedAt`. No charge.
2. If `pendingChange`: apply it to the next period.
3. Create the invoice for the next period with the price's line, tax and the next number of the
   series.
4. Create the payment for it with the provider's recurring call.
5. Move the period forward when the payment succeeds, through the payment's existing status
   hook. A payment that is still pending (SEPA) moves it as well, and a later failure moves the
   subscription to `past_due`.

The period end is calculated from the period start, not from the moment the job ran, so a job
that runs late does not shift the dates. Monthly periods keep the day of the month of the first
period start where the month has it, and use the month's last day where it does not (a
subscription started on 31 January renews on 28 or 29 February, then 31 March). The
calculation is done in UTC unless the host sets `subscriptions.timeZone`.

Webhooks do not create renewals. They update the payment as today, and the payment's hook
updates the subscription.

## Failed payments and dunning

A failed renewal sets `past_due` and schedules retries. Default schedule: 1, 3, 5 and 7 days
after the first failure, configurable as `subscriptions.retrySchedule`. Each retry is a new
payment for the same invoice; the invoice keeps its number.

When the schedule runs out, the subscription becomes `unpaid` (default) or `canceled`, set by
`subscriptions.whenRetriesRunOut`. The invoice becomes `uncollectible`.

The host is told at each step through a hook (see below). A customer can pay an open renewal
invoice at any moment through a normal checkout. When it succeeds the subscription becomes
`active` again and the retries stop.

## Cancellation and pause

- `cancelSubscription(payload, id, { at: 'periodEnd' | 'now' })`. At the period end is the
  default and charges nothing more. `now` ends at once; a refund for the unused time is the
  host's choice, through `prorate` and `refundPayment`.
- A cancellation at the period end can be withdrawn until the period ends.

### Pause

**Decision 3: pause.** Option A: no pause in the first version. Option B: pause with a
`resumesAt`, in which the period is extended by the paused time. Option C: pause skips whole
periods (no charge, no access, periods keep their dates).
**Recommendation: A**, with the status reserved, and C later if a host asks. Pause rules differ
per business and none of the providers needs it for option A of decision 2.

## Plan changes and proration

`changeSubscriptionPlan(payload, id, { price, quantity?, at: 'now' | 'periodEnd' })`.

- **Upgrade, `now`** (the default when the new period price is higher): the plugin calculates
  the proration, creates an invoice and a payment for the difference, and switches the price
  once that payment succeeds. The period end does not change.
- **Downgrade** (default `periodEnd`): stored as `pendingChange` and applied at the next
  renewal. No credit is given.
- A host can ask for a downgrade `now`. The credit is then returned by `prorate` and the host
  decides: a refund, or a credit applied to the next renewal (stored as `creditBalance` on the
  subscription).

The proration function is public and has no database access, so a host can show the figures
before the customer pays:

```typescript
prorate({
  from: { amount: 1500, label: 'Studio plan', taxRate: 21 },
  to: { amount: 3000, label: 'Kiln plan', taxRate: 21 },
  period: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
  at: '2026-12-18T00:00:00Z',
  currency: 'EUR',
})
// 14 of 31 days remain: { credit: 677, charge: 1355, amountDue: 678, creditLeft: 0, lines: [...] }
```

- Time is measured in whole seconds by default. `unit: 'day'` counts calendar days in a time
  zone, so a DST change does not move a day boundary and 29 February counts as a day.
- The credit and the charge are each rounded half away from zero, to the currency's minor
  unit. With equal prices they are equal, so a change between two prices that are the same
  costs exactly nothing.
- `amountDue` is never negative. A credit larger than the charge is returned as `creditLeft`.
- Currencies that differ between the two prices are refused. A period that has ended, or that
  has not started, is refused.

**Decision 4: how the credit appears on the invoice.** Option A: a credit line with a negative
amount and the old price's tax rate. Invoices refuse negative lines today, so this changes
invoices: negative lines are accepted, the invoice total must stay 0 or more, a discount is
refused on an invoice whose tax group is negative, and a refund of such an invoice splits tax
by the invoice's total tax figure. Option B: the credit as the invoice's `discountAmount`, which
needs no change to invoices but spreads the credit over the new price's tax rate, which is
wrong when the two prices have different rates.
**Recommendation: A.** The invoice then shows what happened ("Credit for unused time on Studio
plan") and the tax per rate is right.

## Hooks and functions for hosts

Functions, all server-side through the Local API:

- `createSubscription(payload, { customer, price, quantity?, provider, trialDays?, redirectUrl })`
  returns the subscription and the first payment's checkout URL (or none during a trial
  without a payment method).
- `cancelSubscription`, `resumeSubscription` (withdraws a cancellation at the period end),
  `changeSubscriptionPlan`, `updatePaymentMethod` (returns a checkout URL), `prorate`,
  `runRenewals`.
- `getSubscriptionStatus(payload, id)` for the host's account page: status, period, pending
  change, next charge and its amount.

Hooks in the plugin option `subscriptions.hooks`:

- `onStatusChange({ subscription, previousStatus })`
- `onRenewal({ subscription, invoice, payment })`
- `onPaymentFailed({ subscription, payment, nextAttemptAt, actionUrl? })`
- `onPlanChange({ subscription, from, to, at })`

Hooks run after the transaction has committed, as `onDuplicatePayment` does today.

## Access defaults

As in 0.17: `prices` and `subscriptions` are readable by admin-collection users and writable by
nobody through REST, GraphQL or the admin panel unless the host sets `access`. The host's own
code writes through the Local API and the functions above. A customer reads their own
subscription only if the host gives `read` access with a `where` on the customer.

Even with write access, the fields the plugin owns (status, periods, provider ids, collection
state) are refused when sent through the API, as `payment.status` is today.

## Idempotency and races

- **One renewal per period.** A renewal claims the period with a counter on the subscription
  (`renewalSequence`), raised in the same transaction that creates the invoice, the way
  payment links use counted relationships today. A second job or server that reads the same
  period finds the counter raised and stops. There is no unique index on invoices for this:
  MongoDB counts every invoice without a subscription as the same empty value in a unique
  index, so the index would refuse ordinary invoices.
- **Provider calls outside the transaction.** As `refundPayment` does, the invoice and the
  payment are reserved and committed first, then the provider is called with an idempotency
  key derived from the payment id (Mollie `Idempotency-Key`, Stripe `idempotencyKey`).
- **Webhooks.** Payment webhooks stay as they are. A subscription only moves through the
  payment hook, which checks the payment's period against the subscription's current period,
  so a late or repeated webhook cannot move a period twice.
- **Plan change during a renewal.** A plan change takes the same counter, so it waits for or
  refuses a renewal that runs at the same time.
- All writes go through `@xtr-dev/payload-tx`, with the retry for transient transaction errors
  that payments use.

## Upgrade steps and migrations

- New collections: `prices`, `subscriptions`. Only added when `subscriptions` is on.
- New fields on billing's payments and invoices: `subscription`, `period`. They are added only
  where this package is installed, and Postgres and SQLite hosts need a migration for them. They are optional fields and need no data
  step.
- New option values: the payment `provider` select is unchanged.
- No upgrade step is needed for existing data. An upgrade step is added only if a later phase
  changes stored data.
- UPGRADING gets a section for the migration.

## Phases

Each phase is one pull request with failing tests first, on all databases, the oldest Payload
and the upgrade test. Billing pull requests are marked "billing". They are merged in billing and released when the
owner says so. This package raises its billing range to that release.

0. Repository set-up like `payload-permissions`: package, build, lint, knip, tests on SQLite,
   Postgres and MongoDB, the oldest Payload, the packed-exports check, release with dry run. The
   upgrade test is switched on after the first release, because it needs a published version.
1. `prorate`, a pure function with no database.
2. Billing: the resolved slugs and config (item 1 of [What billing must offer](#what-billing-must-offer)).
3. Billing: credit lines on invoices (decision 4). Then the plan-change invoice helper here.
4. `prices` and `subscriptions` collections, access defaults, statuses.
5. Billing: optional provider methods for saved payment methods, on the test provider first.
6. `createSubscription` and the first payment, with the test provider.
7. Renewal job, period calculation, invoices per period, with the test provider.
8. Dunning: retries, `past_due`, `unpaid`, hooks.
9. Cancellation and plan changes.
10. Billing and here: Mollie customers, mandates, recurring payments.
11. Billing and here: Stripe customers, saved payment methods, off-session renewals,
    `requires_action`.
12. Docs pages complete, then Kiln uses it (after a release).

## Out of scope for the first version

- Pause (decision 3).
- Stripe Subscriptions and Mollie Subscriptions as the drivers of renewals (decision 2).
- Metered billing, seat changes within a period, coupons with a lifetime.
- Importing subscriptions that exist at a provider.
- Emails and a customer portal.
