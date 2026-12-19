# Providers

The plugin charges through billing's providers. A provider must be able to save a payment
method and charge it later, which billing calls `recurring`. The test provider, Mollie and
Stripe can.

Configure the providers in `billingPlugin`, as for any billing payment. The plugin needs no
options of its own for them. Pass the provider's key to `createSubscription`:

```typescript
await createSubscription(payload, { price: priceId, provider: 'mollie', ...customer })
```

## Mollie

- The first payment goes through Mollie's checkout page. Send the customer to `checkoutUrl`.
- Billing creates a Mollie customer for it. When the payment is paid, Mollie's webhook gives
  billing the mandate, and the plugin stores it in the subscription's `providerIds`.
- Renewals are Mollie payments on that mandate, without the customer.
- A renewal by direct debit stays pending for days. The subscription stays `active`, with
  `dunning.invoice` set, until Mollie reports the outcome through the webhook. When the debit
  fails, the subscription becomes `past_due`.

Your Mollie account needs a payment method that can be charged later, such as cards or SEPA
Direct Debit.

## Stripe

- The first payment is a PaymentIntent that your own page confirms with Stripe.js. There is no
  `checkoutUrl`. Get the client secret with billing's `getStripeClientSecret` and show your
  payment page.
- Billing creates a Stripe customer for it. When the payment succeeds, Stripe's webhook gives
  billing the payment method, and the plugin stores it in `providerIds`.
- Renewals charge that payment method off session.
- A renewal that Stripe declines makes the subscription `past_due` at once.
- When the bank wants the customer to confirm a renewal, the payment stays pending. The
  subscription stays `active`, with `dunning.invoice` set. Bring the customer to your payment
  page to confirm it with the client secret. With billing's `pendingPaymentExpiry` option, a
  payment nobody confirms is canceled after a day. The subscription then becomes `past_due`
  and its retries start.
- The same holds for an upgrade that the bank wants confirmed, and for the first payment at the
  end of a trial. `result.checkoutUrl` of `changeSubscriptionPlan` and `actionUrl` of
  `onPaymentFailed` are `null`. Confirm the payment on your own page with the client secret.
  See [An upgrade now](./managing.md#an-upgrade-now) and
  [Without a saved payment method](./dunning.md#without-a-saved-payment-method).

Stripe needs the provider's `webhookSecret` for the webhook.

## The test provider

For development and tests. See [Start a subscription](./subscriptions.md) and billing's
`settleTestPayment`.
