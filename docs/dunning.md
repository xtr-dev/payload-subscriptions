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

At the end of a trial there is no saved payment method. The customer has to pay the first
payment through its checkout page. This counts as the first failure: the schedule then
reminds the host through `onPaymentFailed`, with the checkout page as `actionUrl`, and the
subscription is `unpaid` when the customer has not paid by the end of it.

## Hooks

Pass `hooks` to be told about changes, for example to send an email:

```typescript
subscriptionsPlugin({
  hooks: {
    onPaymentFailed: async ({ subscription, payment, nextAttemptAt, actionUrl }) => {
      // Tell the customer. actionUrl is where they can pay, when there is one
    },
    onRenewal: async ({ subscription, invoice, payment }) => {
      // A period after the first was paid
    },
    onStatusChange: async ({ subscription, previousStatus }) => {
      // For example: give or take away access
    },
    onPlanChange: async ({ subscription, from, to, at }) => {
      // from and to are { price, quantity }
    },
  },
})
```

The hooks run after the change is committed. An error in a hook is logged and changes
nothing.
