# Failed payments and retries

When a renewal fails, the subscription becomes `past_due` and the plugin tries the same
invoice again on a schedule. This is called dunning.

## The schedule

The retries happen a number of days after the first failure. The default is `[1, 3, 5, 7]`:
four retries, the last a week after the failure.

```typescript
subscriptionsPlugin({
  retrySchedule: [1, 3, 5, 7],
  whenRetriesRunOut: 'unpaid',
})
```

`runRenewals` runs the retries that are due, so the job that renews also retries. Each retry is
a new payment for the same invoice. The invoice keeps its number.

The first failure counts from the moment it happened, and never earlier than the start of the
period. `dunning` on the subscription shows where it stands:

| Field | |
|---|---|
| `attempts` | Failed attempts so far |
| `firstFailedAt` | The first failure, from which the schedule counts |
| `nextAttemptAt` | The next retry, or empty when there is none |
| `lastFailure` | Why the last attempt failed |
| `invoice` | The unpaid invoice |

## When a retry succeeds

The subscription becomes `active` again and `dunning` is cleared. The invoice is paid.

## When the retries run out

After the last retry fails, the subscription becomes `unpaid`, or `canceled` with
`whenRetriesRunOut: 'canceled'`. The invoice becomes `uncollectible`. Nothing is charged after
that.

## Without a saved payment method

At the end of a trial there is no saved payment method, so the customer has to pay the first
payment themselves. This counts as the first failure: the schedule then reminds the host
through `onPaymentFailed`, and the subscription is `unpaid` when the customer has not paid by
the end of it.

With Mollie and the test provider, `actionUrl` is the payment's checkout page. Stripe has no
checkout page, so `actionUrl` is `null`. Send the customer a link to your own payment page
instead, with the payment's id in it. That page checks that the payment belongs to the customer
who opens it, gets the client secret with billing's `getStripeClientSecret(payload, paymentId)`
and confirms the payment with Stripe.js, as for the first payment (see
[Providers](./providers.md#stripe)).

## Hooks

Pass `hooks` to be told about changes, for example to send an email:

```typescript
subscriptionsPlugin({
  hooks: {
    onPaymentFailed: async ({ subscription, payment, nextAttemptAt, actionUrl }) => {
      // Tell the customer. actionUrl is the checkout page, or null when there is none, as
      // with Stripe. For a pending Stripe payment, link to your own payment page for payment.id
    },
    onRenewal: async ({ subscription, invoice, payment }) => {
      // A period after the first was paid
    },
    onStatusChange: async ({ subscription, previousStatus, payload, req }) => {
      // For example: give or take away access, or queue an email with payload.jobs.queue
    },
    onPlanChange: async ({ subscription, from, to, at }) => {
      // from and to are { price, quantity }
    },
  },
})
```

The hooks run after the change is committed. An error in a hook is logged and changes
nothing.

Every hook also gets `payload` and `req`. `req` is the request that made the change, outside
its transaction, so writes and jobs you start with it are stored. It is `undefined` when the
change came from a renewal run, which has no request. Use `payload` alone there.

`onStatusChange` is called once for every status change, also for the changes the plugin
makes itself: the first payment, a failed renewal, the end of the retries, and a renewal run
that ends a subscription canceled at the period end. A webhook that arrives twice, or two
renewal runs at the same moment, still call it once.
