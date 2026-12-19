# Prices and subscriptions

The plugin adds two collections, `prices` and `subscriptions`, and fields to billing's payments
and invoices.

```typescript
import { billingPlugin, testProvider } from '@xtr-dev/payload-billing'
import { subscriptionsPlugin } from '@xtr-dev/payload-subscriptions'

export default buildConfig({
  // ...
  plugins: [
    billingPlugin({ providers: [testProvider({ enabled: true })] }),
    // After billingPlugin: it adds fields to billing's collections
    subscriptionsPlugin({ productCollection: 'plans' }),
  ],
})
```

Listed before `billingPlugin`, or without it, the plugin stops Payload at start with an error
that says so.

## Options

| Option | Default | |
|---|---|---|
| `productCollection` | none | Your collection of products or plans. Adds a `product` relationship to prices |
| `customerCollection` | none | Your customers collection. Adds a `customer` relationship to subscriptions. Use the same one as billing's `customerRelationSlug` |
| `retrySchedule`, `whenRetriesRunOut`, `hooks` | | See [Failed payments and retries](./dunning.md) |
| `timeZone` | `'UTC'` | The time zone in which periods are counted, see [Periods](./subscriptions.md#periods) |
| `collections.prices` | `'prices'` | A slug, or `{ slug?, access? }` |
| `collections.subscriptions` | `'subscriptions'` | A slug, or `{ slug?, access? }` |

## Prices

A price is what a subscription pays for one period.

| Field | |
|---|---|
| `name` | Shown on invoices, for example "Studio plan, monthly" |
| `product` | Your product, with `productCollection` |
| `amount` | For one period, a whole number in the currency's smallest unit |
| `currency` | An ISO 4217 code. Stored in upper case |
| `interval` | `day`, `week`, `month` or `year` |
| `intervalCount` | A whole number from 1, default 1. A quarterly price is `month` with 3 |
| `trialDays` | Optional. Days before the first charge |
| `taxRate`, `taxCategory` | As on billing's invoice lines |
| `pricesIncludeTax` | As on billing's invoices |
| `active` | An inactive price takes no new subscriptions. Running ones keep it |

Once a subscription uses a price, its `amount`, `currency`, `interval`, `intervalCount`,
`taxRate`, `taxCategory` and `pricesIncludeTax` cannot change: such an update is refused with a
400 on the field. Create a new price instead. The name and `active` can always change.

## Subscriptions

A subscription is created and changed by the plugin's functions, not by writing the document.
See [Start a subscription](./subscriptions.md).

| Field | |
|---|---|
| `price`, `quantity` | What the subscription pays each period |
| `provider` | One of billing's providers |
| `status` | See below |
| `customer` | With `customerCollection` |
| `customerInfo`, `billingAddress` | Copied onto every invoice of the subscription |
| `currentPeriodStart`, `currentPeriodEnd` | The period that is paid or being collected |
| `trialEnd` | When the trial ends |
| `billingAnchor`, `periodNumber` | Where the periods are counted from, and which period is the current one |
| `cancelAtPeriodEnd`, `canceledAt`, `endedAt` | Cancellation |
| `pendingChange` | A plan change that takes effect at the end of the period: `price` and `quantity`. See [A downgrade](./managing.md#a-downgrade) |
| `pendingUpgrade` | A plan change that takes effect when its invoice is paid: `price`, `quantity` and `invoice`. See [An upgrade now](./managing.md#an-upgrade-now) |
| `dunning` | Retries of a failed renewal |
| `renewalSequence` | Raised by every renewal and plan change |
| `renewalCharge` | Optional select: `plan`, `invoice`, `payment` or `unknown`. The step of a renewal charge that has not finished, empty when none is open. See [When a run stops partway](./renewals.md#when-a-run-stops-partway) |
| `renewalChargeClaim` | Optional number. The `renewalSequence` of the renewal that opened the charge |
| `renewalChargeLease` | Optional date. When the run that works on the charge started or took it over |
| `renewalChargeInvoice` | Optional text. The id of the invoice the charge pays, once a payment for it is started |
| `providerIds` | The customer and mandate or payment method at the provider |
| `metadata` | Yours |

| Status | |
|---|---|
| `incomplete` | Created, the first payment is not paid yet |
| `trialing` | In a trial |
| `active` | The current period is paid, or its renewal payment is pending: a direct debit that has not cleared, or a Stripe payment that waits for the customer to confirm it |
| `past_due` | A renewal failed, or a trial ended without a payment, and the retries run |
| `unpaid` | The retries ran out. No more charges |
| `canceled` | Ended |

### Status and access

`getSubscriptionStatus` returns `entitled`, which is `true` when the status is `trialing`,
`active` or `past_due`, and `false` for the other statuses. It reads the status alone. It does
not look at the date, at a pending payment or at `cancelAtPeriodEnd`. This table is what
`entitled` is in each case:

| The subscription | `status` | `entitled` |
|---|---|---|
| The first payment is not paid yet | `incomplete` | `false` |
| In a trial | `trialing` | `true` |
| The current period is paid | `active` | `true` |
| A renewal by direct debit has not cleared | `active`, with `dunning.invoice` set | `true` |
| A Stripe renewal waits for the customer to confirm it | `active`, with `dunning.invoice` set | `true` |
| That Stripe renewal was canceled by billing's `pendingPaymentExpiry` | `past_due` | `true` |
| A renewal failed, and the retries run | `past_due` | `true` |
| The trial ended, and the customer has not paid the first payment | `past_due` | `true` |
| The retries ran out | `unpaid`, or `canceled` with `whenRetriesRunOut: 'canceled'` | `false` |
| Canceled at the period end, and the period has not ended | `active`, with `cancelAtPeriodEnd` | `true` |
| Canceled at the period end, and a renewal run passed the end | `canceled` | `false` |
| Canceled now | `canceled` | `false` |

The status changes only when a payment settles, when a function of the plugin is called, or when
[`runRenewals`](./renewals.md) runs. A subscription whose `currentPeriodEnd` has passed keeps its
status, and its `entitled`, until the next run.

`entitled` is the plugin's rule. For a stricter one, read `status` and `dunning.invoice`. For
example, refuse access while a renewal is pending or `past_due`.

Only `metadata`, `customerInfo` and `billingAddress` can be changed by a write to the document.
A write that changes any other field is refused with a 400 on that field, through the API and
through your own Local API calls alike. Sending a field with the value it has is not a change,
so the admin panel can save a subscription.

## Fields on billing's payments and invoices

Payments and invoices get `subscription`, the subscription they belong to, and
`subscriptionPeriod`, with the `start` and `end` of the period they are for. Only the plugin
writes them. A payment that points at a subscription moves that subscription when it succeeds,
so a write that sets the field otherwise is refused with a 400.

Invoices also get `subscriptionRenewal`, a number: the `renewalSequence` of the renewal that
created the invoice. It is empty on other invoices, such as the first one and that of a plan
change. A run that finishes a stopped renewal finds the invoice by it, see
[When a run stops partway](./renewals.md#when-a-run-stops-partway). Only the plugin writes it,
and a write that changes it is refused with a 400.

## Access

As billing's collections since 0.17: users of the admin collection can read prices and
subscriptions, and nobody can create, update or delete them through REST, GraphQL or the admin
panel. Your own code writes through the Local API, which skips access by default. Pass `access`
to change this:

In this example, staff sign in through `users`, the admin collection, and customers through
their own auth collection `customers`. Customers read their own subscriptions:

```typescript
import type { Access } from 'payload'

const readSubscriptions: Access = ({ req }) => {
  // Staff read every subscription
  if (req.user?.collection === 'users') return true
  // A customer reads the subscriptions whose `customer` is them
  if (req.user?.collection === 'customers') return { customer: { equals: req.user.id } }
  return false
}

export default buildConfig({
  admin: { user: 'users' },
  plugins: [
    billingPlugin({ customerRelationSlug: 'customers', providers: [/* as before */] }),
    subscriptionsPlugin({
      customerCollection: 'customers',
      collections: { subscriptions: { access: { read: readSubscriptions } } },
    }),
  ],
  // ...
})
```

Check `req.user.collection` before you compare ids. Each auth collection counts its ids on its
own, so a user of another auth collection can have the id of a customer. A filter on
`req.user.id` alone gives that user the customer's subscriptions.

What you set replaces the default of that operation. The fields the plugin keeps stay refused,
whatever the access.
