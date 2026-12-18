# Prices and subscriptions

The plugin adds two collections, `prices` and `subscriptions`, and two fields to billing's
payments and invoices.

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
| `pendingChange` | A plan change that takes effect at the end of the period |
| `dunning` | Retries of a failed renewal |
| `renewalSequence` | Raised by every renewal and plan change |
| `providerIds` | The customer and mandate or payment method at the provider |
| `metadata` | Yours |

| Status | |
|---|---|
| `incomplete` | Created, the first payment is not paid yet |
| `trialing` | In a trial |
| `active` | The current period is paid |
| `past_due` | A renewal failed and is being retried |
| `unpaid` | The retries ran out. No more charges |
| `canceled` | Ended |

Only `metadata`, `customerInfo` and `billingAddress` can be changed by a write to the document.
A write that changes any other field is refused with a 400 on that field, through the API and
through your own Local API calls alike. Sending a field with the value it has is not a change,
so the admin panel can save a subscription.

## Fields on billing's payments and invoices

Payments and invoices get `subscription`, the subscription they belong to, and
`subscriptionPeriod`, with the `start` and `end` of the period they are for. Only the plugin
writes them. A payment that points at a subscription moves that subscription when it succeeds,
so a write that sets the field otherwise is refused with a 400.

## Access

As billing's collections since 0.17: users of the admin collection can read prices and
subscriptions, and nobody can create, update or delete them through REST, GraphQL or the admin
panel. Your own code writes through the Local API, which skips access by default. Pass `access`
to change this:

```typescript
subscriptionsPlugin({
  collections: {
    subscriptions: {
      // Customers read their own subscriptions
      access: { read: ({ req }) => (req.user ? { customer: { equals: req.user.id } } : false) },
    },
  },
})
```

What you set replaces the default of that operation. The fields the plugin keeps stay refused,
whatever the access.
