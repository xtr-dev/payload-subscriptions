# Renewals

`runRenewals` charges every subscription whose period has ended. Run it on a schedule: every 15
minutes is a good start.

```typescript
import { runRenewals } from '@xtr-dev/payload-subscriptions'

const result = await runRenewals(payload)
// { renewed: [...], ended: [...], skipped: [...], failed: [...] }
```

Or use Payload's job queue. The plugin registers a task, `subscriptionRenewals`
(`RENEWAL_TASK_SLUG`), and queues nothing by itself:

```typescript
export default buildConfig({
  jobs: {
    autoRun: [{ cron: '*/15 * * * *', queue: 'default' }],
    // Queue the task on a schedule of its own, or from your own cron:
    // await payload.jobs.queue({ task: 'subscriptionRenewals', input: {} })
  },
})
```

## What a renewal does

For each `active` or `trialing` subscription whose `currentPeriodEnd` has passed:

1. A subscription with `cancelAtPeriodEnd` becomes `canceled`, with `endedAt` at the period
   end. Nothing is charged.
2. A plan change that waits for the period end (`pendingChange`) takes effect. The new price's
   periods are counted from here.
3. The next period begins: `currentPeriodStart` and `currentPeriodEnd` move on, and
   `periodNumber` goes up by one.
4. The plugin creates the invoice for the new period, with billing's next number and tax.
5. It creates a payment that charges the saved payment method, without the customer.

What the payment does next decides the status:

| The payment | The subscription |
|---|---|
| Succeeds | Stays `active`. The invoice is paid |
| Fails | Becomes `past_due`. `dunning.invoice` is the unpaid invoice |
| Waits, for a direct debit to clear or for the customer to confirm | Stays `active`, with `dunning.invoice` set until the payment settles |

The period moves on in every case. A subscription that is `past_due` is not renewed again until
it is paid. Its retries are described in [Failed payments and retries](./dunning.md).

## The end of a trial

When a trial ends, the subscription has no saved payment method yet. The renewal then creates
a first payment, which the customer has to pay through its checkout page, and the subscription
becomes `past_due` until they do. The `onPaymentFailed` hook gets the payment's checkout page
as `actionUrl`.

## One renewal per period

Each subscription is claimed with one atomic update of its `renewalSequence` before anything
is charged. Two runs at the same moment, on one server or on several, charge a period once:
the run that loses the claim lists the subscription in `skipped`.

The claim is committed before the provider is asked to charge. A renewal that throws after it
(the provider cannot be reached, billing refuses the invoice) leaves the subscription
`past_due`, with the error in `dunning.lastFailure`, and lists it in `failed`.

## Missed periods

A subscription renews one period per run. When renewals did not run for a while, the following
runs charge each missed period in turn.

## Options

| Option | Default | |
|---|---|---|
| `now` | The current time | The moment the run counts as. For tests and scripts |
| `limit` | 100 | At most this many subscriptions per run |

## With the test provider

A subscription of the test provider can ask for the outcome of its renewals in its own
`metadata`: `{ testRenewalOutcome: 'failed' }` or `'pending'`. The plugin passes it on to the
renewal payment, where billing's test provider reads it.
