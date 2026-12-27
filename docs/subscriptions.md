# Start a subscription

`createSubscription` starts a subscription to a price. It runs on your server, through the
Local API, like every function of the plugin.

```typescript
import { createSubscription } from '@xtr-dev/payload-subscriptions'

const { subscription, checkoutUrl } = await createSubscription(payload, {
  price: priceId,
  provider: 'test',
  customerInfo: { name: 'Ada Lovelace', email: 'ada@example.com' },
  billingAddress: { line1: 'Keizersgracht 1', city: 'Amsterdam', postalCode: '1015 CJ', country: 'NL' },
  redirectUrl: 'https://example.com/account?token={returnToken}',
})
// Send the customer to checkoutUrl
```

## What happens

1. The plugin creates the subscription with status `incomplete`.
2. It creates the invoice for the first period, with billing's next invoice number and the
   price's tax.
3. It creates a first payment for that invoice at the provider. The first payment asks the
   customer to agree to later charges, and saves their payment method.
4. When the payment succeeds, the subscription becomes `active`. The saved payment method is
   stored in `providerIds`, and the invoice is paid.
5. When the payment fails or is canceled, the subscription becomes `canceled` and its first
   invoice becomes `void`. Start a new one to try again.

### A payment that succeeds after the subscription ended

A customer can still have the checkout page open when the subscription ends, because the
first payment failed or because you canceled the subscription. When a payment of a `canceled`
subscription succeeds after that, the subscription stays `canceled` and the plugin refunds the
payment in full with billing's `refundPayment`. The same holds for the open invoice of a past
due subscription that you canceled, and for the payment of a plan change.

The refund starts after the payment's new status is committed. It uses the idempotency key
`subscription-late-payment-<payment id>`, so a webhook that arrives twice refunds once. A
void invoice stays `void`; billing records the payment on it in `payment` and `paidAt`.

A refund that fails is logged as an error, and you refund the payment by hand. With Stripe it
always fails, because billing cannot refund through Stripe: refund the payment in Stripe's
dashboard.

The provider must support saved payment methods: the test provider, Mollie or Stripe. With
Stripe there is no `checkoutUrl`; see [Providers](./providers.md).

When the first payment cannot be created at all, for example because billing refuses the
invoice, `createSubscription` throws and the subscription is `canceled`.

## With a trial

A price with `trialDays` starts a subscription with status `trialing`. Nothing is charged and
no invoice is created. `trialEnd` and `currentPeriodEnd` are the end of the trial, and the
first paid period starts there.

## Periods

The first period starts at `at` (now by default). Every period end is counted from that start,
the `billingAnchor`: a monthly subscription that starts on 31 January ends its periods on 28
February, 31 March, 30 April. A late renewal does not move the dates.

Periods are counted in the plugin's `timeZone` option, `UTC` by default. A period ends at the
same time on the wall, also across a change to summer time.

## Arguments

| Argument | |
|---|---|
| `price` | The price. It must be `active` |
| `provider` | A billing provider that can save payment methods |
| `quantity` | Default 1. The invoice line's quantity |
| `customerInfo`, `billingAddress` | Copied onto every invoice. Required by billing unless it has `customerRelationSlug` |
| `customer` | Your customer document, with the plugin's `customerCollection` option |
| `redirectUrl` | Where the customer goes after the first payment, as on billing payments |
| `metadata` | Yours |
| `at` | When the subscription starts. Now by default |
| `req` | Pass the request to run in its transaction |

It returns `{ subscription, invoice, payment, checkoutUrl }`. During a trial the last three are
`null`.

## When it refuses

`createSubscription` throws a `SubscriptionError` with a `code`:

| `code` | When |
|---|---|
| `not-found` | The price does not exist |
| `price-inactive` | The price is not `active` |

Errors from billing (a provider that cannot save payment methods, missing customer details)
are passed on as billing throws them.
