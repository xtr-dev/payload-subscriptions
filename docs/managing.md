# Plan changes and cancellation

These functions change a subscription. Call them from your own endpoints, after you check
that the user may change it: the plugin's collections allow no writes, and these functions
check nothing about the user.

## Change the plan

```typescript
import { changeSubscriptionPlan } from '@xtr-dev/payload-subscriptions'

const result = await changeSubscriptionPlan(payload, subscriptionId, {
  price: kilnPlan.id,
  quantity: 1,
})
```

When the change happens depends on the change:

| The change | When | What the customer pays |
|---|---|---|
| To a price that costs more, with the same interval | Now | The difference for the rest of the period |
| To a price that costs less, or the same | At the period end | The new price from the next period |
| To a price with another interval | At the period end | The new price from the next period |

Pass `at: 'now'` or `at: 'periodEnd'` to choose for yourself. A change to another interval can
only happen at the period end.

### An upgrade now

The plugin creates an invoice with two lines: the new plan for the rest of the period, and a
credit line for the unused time of the current plan. The credit line has a negative amount.
The customer pays the difference with their saved payment method. The calculation is
[`prorate`](./proration.md).

The subscription moves to the new plan when that payment succeeds. The period end stays the
same. When the payment fails, nothing changes and the invoice is voided.

`result.applied` tells you whether the subscription is on the new plan now. When the bank asks
the customer to confirm, `applied` is `false` and `result.payment` is still `pending`. Where the
customer confirms depends on the provider:

```typescript
import { getStripeClientSecret } from '@xtr-dev/payload-billing/stripe'
import { changeSubscriptionPlan } from '@xtr-dev/payload-subscriptions'

const result = await changeSubscriptionPlan(payload, subscriptionId, { price: newPriceId, at: 'now' })

if (!result.applied && result.payment?.status === 'pending') {
  if (result.checkoutUrl) {
    // Mollie and the test provider: send the customer to the checkout page
    return Response.redirect(result.checkoutUrl, 303)
  }
  // Stripe has no checkout page: your payment page confirms the PaymentIntent with Stripe.js
  const clientSecret = await getStripeClientSecret(payload, result.payment.id)
  return Response.json({ clientSecret })
}
```

The plan changes once the customer has confirmed. Until then, the subscription takes no other
change: a second call is refused with `change-in-progress`.

### A downgrade

A change at the period end is stored in `pendingChange`. The next renewal applies it and
charges the new price. Ask for the current price again to withdraw it.

A downgrade with `at: 'now'` applies at once. Nothing is charged, and
`result.proration.creditLeft` is the unused credit. Refunding it or keeping it is up to you.

## Cancel

```typescript
import { cancelSubscription, resumeSubscription } from '@xtr-dev/payload-subscriptions'

await cancelSubscription(payload, subscriptionId) // at the period end
await resumeSubscription(payload, subscriptionId) // withdraws that
await cancelSubscription(payload, subscriptionId, { at: 'now' })
```

A cancellation at the period end sets `cancelAtPeriodEnd`. The subscription stays active until
the period ends. The renewal then ends it instead of charging. Until then,
`resumeSubscription` withdraws the cancellation.

A cancellation now ends the subscription at once and stops any retries. The plugin refunds
nothing. To refund the unused time, use `prorate` and billing's `refundPayment`.

## Give or refuse access

```typescript
import { getSubscriptionStatus } from '@xtr-dev/payload-subscriptions'

const { entitled, status, currentPeriodEnd, cancelAtPeriodEnd } = await getSubscriptionStatus(
  payload,
  subscriptionId,
)
```

`entitled` is true for a subscription that is `trialing`, `active` or `past_due`. That includes
a renewal payment that is still pending and a renewal that failed while its retries run. See
[Status and access](./collections.md#status-and-access) for every case, and read `status` for
stricter rules.

## Replace a failed payment method

A customer whose card failed pays the open invoice. `payOpenInvoice` creates the payment. How the
customer pays it depends on the provider: Mollie and the test provider have a checkout page, and
Stripe has none. Stripe's payment is confirmed on your own page with Stripe.js, as for the first
payment (see [Providers](./providers.md#stripe)).

```typescript
import { getStripeClientSecret } from '@xtr-dev/payload-billing/stripe'
import { payOpenInvoice } from '@xtr-dev/payload-subscriptions'

const payment = await payOpenInvoice(payload, subscriptionId, {
  redirectUrl: 'https://example.com/account',
})

if (payment.checkoutUrl) {
  // Mollie and the test provider: send the customer to the checkout page
  return Response.redirect(payment.checkoutUrl, 303)
}
// Stripe: your payment page confirms the PaymentIntent with this secret and Stripe.js
const clientSecret = await getStripeClientSecret(payload, payment.id)
return Response.json({ clientSecret })
```

Check first that the subscription belongs to the customer who asks. With the client secret, a
browser can confirm the payment and read its amount.

This works for a subscription that is `past_due` or `unpaid`. The payment method they use is
saved, and the renewals charge it from then on. When the payment succeeds, the subscription is
`active` again.

Replacing the payment method of a subscription that is paid up is not supported. The plugin
has no function for it, with any provider.

## Errors

The functions throw a `SubscriptionError` with a `code`:

| Code | |
|---|---|
| `not-found` | The subscription or price does not exist |
| `wrong-status` | The subscription cannot take this change in its status |
| `price-inactive` | The price takes no new subscriptions |
| `price-mismatch` | Another currency, or another interval for a change now |
| `change-in-progress` | An upgrade waits for its payment |
| `renewal-in-progress` | A renewal or another change runs at the same moment. Try again |
