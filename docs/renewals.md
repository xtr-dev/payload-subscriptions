# Renewals

`runRenewals` charges every subscription whose period has ended, and retries the past due ones
whose next attempt is due. Nothing calls it for you. Run it on a schedule: every 15 minutes is
a good start.

```typescript
import { runRenewals } from '@xtr-dev/payload-subscriptions'

const result = await runRenewals(payload)
// { renewed: [...], retried: [...], ended: [...], skipped: [...], failed: [...] }
```

Choose one of the two setups below. Use the job queue on a server that keeps running. Use a
scheduled route on a serverless host, or with a Payload version older than 3.49.

## Run renewals from the job queue

The plugin registers a task, `subscriptionRenewals` (`RENEWAL_TASK_SLUG`), and queues nothing by
itself. Payload queues a task on a cron when the task has a `schedule`, which needs Payload 3.49
or later.

1. Give the task a schedule. Add this function to `plugins`, after `subscriptionsPlugin`:

   ```typescript
   import type { Config } from 'payload'

   import { RENEWAL_TASK_SLUG } from '@xtr-dev/payload-subscriptions'

   // Queues the renewal task every 15 minutes on the queue `default`
   const scheduleRenewals = (config: Config): Config => ({
     ...config,
     jobs: {
       ...config.jobs,
       tasks: (config.jobs?.tasks ?? []).map((task) =>
         task.slug === RENEWAL_TASK_SLUG
           ? { ...task, schedule: [{ cron: '*/15 * * * *', queue: 'default' }] }
           : task,
       ),
     },
   })
   ```

2. Run the queue `default` with `autoRun` in your config. On each tick, `autoRun` queues the
   scheduled task when it is due and runs the jobs that are waiting:

   ```typescript
   export default buildConfig({
     jobs: { autoRun: [{ cron: '* * * * *', queue: 'default' }] },
     plugins: [
       billingPlugin({ providers: [/* as before */] }),
       subscriptionsPlugin({ productCollection: 'plans' }),
       scheduleRenewals,
     ],
     // ...
   })
   ```

3. Start Payload with its crons when the server starts. In Next.js, `autoRun` runs only once
   Payload is loaded with `cron: true`, which otherwise happens at the first admin visit or API
   call. Mailing has the `instrumentation.ts` file for this, see
   [Start the job runner when the server starts](https://github.com/xtr-dev/payload-mailing/blob/main/docs/queue.md#start-the-job-runner-when-the-server-starts).

A run of the task is a job in `payload-jobs`, with the counts `renewed`, `ended` and `failed` as
its output. Payload deletes a job that completed, unless you set `jobs.deleteJobOnComplete:
false`. The renewal of a subscription that failed has its error in `dunning.lastFailure`.

## Run renewals from a scheduled route

Call `runRenewals` from a route that your host's cron calls, such as Vercel Cron or a system
cron with `curl`. The route checks a secret, so nobody else can start a run:

```typescript
// src/app/cron/renewals/route.ts
import config from '@payload-config'
import { runRenewals } from '@xtr-dev/payload-subscriptions'
import { getPayload } from 'payload'

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401 })
  }
  const payload = await getPayload({ config })
  const result = await runRenewals(payload)
  for (const { subscriptionId, error } of result.failed) {
    payload.logger.error({ subscriptionId }, `Renewal failed: ${error}`)
  }
  return Response.json({
    ended: result.ended.length,
    failed: result.failed,
    renewed: result.renewed.length,
    retried: result.retried.length,
  })
}
```

Call it every 15 minutes with the header `Authorization: Bearer <CRON_SECRET>`. Vercel Cron
sends that header when the project has a `CRON_SECRET` environment variable.

## What a renewal does

For each `active` or `trialing` subscription whose `currentPeriodEnd` has passed:

1. A subscription with `cancelAtPeriodEnd` becomes `canceled`, with `endedAt` at the period
   end. Nothing is charged.
2. The next period begins: `currentPeriodStart` and `currentPeriodEnd` move on, and
   `periodNumber` goes up by one. The same write opens the period's charge, see
   [When a run stops partway](#when-a-run-stops-partway).
3. A plan change that waits for the period end (`pendingChange`) takes effect. The new price's
   periods are counted from here.
4. The plugin creates the invoice for the new period, with billing's next number and tax.
5. It creates a payment that charges the saved payment method, without the customer, and
   closes the charge.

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
a first payment, which the customer has to pay, and the subscription becomes `past_due` until
they do.

With Mollie and the test provider, the `onPaymentFailed` hook gets the payment's checkout page
as `actionUrl`. Stripe has no checkout page, so `actionUrl` is `null`. Send the customer a link
to your own payment page instead, which confirms the payment with the client secret from
billing's `getStripeClientSecret`. See
[Failed payments and retries](./dunning.md) and [Providers](./providers.md#stripe).

## One renewal per period

Each subscription is claimed with one atomic update of its `renewalSequence` before anything
is charged. Two runs at the same moment, on one server or on several, charge a period once:
the run that loses the claim lists the subscription in `skipped`.

The claim is committed before the provider is asked to charge. A renewal that throws after it
(the provider cannot be reached, billing refuses the invoice) leaves the subscription
`past_due`, with the error in `dunning.lastFailure`, and lists it in `failed`. Its invoice is
voided, so the retries do not charge it.

## When a run stops partway

A run can stop between the claim and the payment: the server restarts, the process is killed,
or the database connection drops. The period has moved on by then, so the next runs would not
renew the subscription again until that period ends. The claim therefore also opens the
period's charge, and a later run finishes it.

The open charge is in four fields of the subscription:

| Field | |
|---|---|
| `renewalCharge` | The step the charge is at, or empty when no charge is open. See the table below |
| `renewalChargeClaim` | The `renewalSequence` of the claim that opened the charge. The invoice of the charge has it as `subscriptionRenewal` |
| `renewalChargeLease` | When the run that works on the charge started or took it over |
| `renewalChargeInvoice` | The id of the invoice, once a payment for it is started |

Only the plugin writes these fields. A run that finds a charge open for longer than 10 minutes
takes it over and goes on from its step, whether or not the period has ended. Of two runs that
try at the same moment, one takes it and the other lists the subscription in `skipped`. Until
then, a run lists the subscription in `skipped` and does not start another renewal for it.

| Step | Where the run stopped | What the next run does |
|---|---|---|
| `plan` | Before it applied the plan change that waited for the period end | Applies it, then goes on with `invoice` |
| `invoice` | Before the payment was started. The invoice may exist | Uses the open invoice with this claim's `subscriptionRenewal`, or creates one. Then creates the payment |
| `payment` | After it started the payment | Finishes with the stored payment. When no payment is stored, sets `unknown` |
| `unknown` | A payment was started and no payment document was stored | Waits for you, see below |

The step from `invoice` to `payment` is itself a claim, so each invoice gets at most one payment
from the renewals. A run that was paused past its lease and wakes up afterwards finds that
another run holds the charge, and stops without writing anything.

While a charge is open, `changeSubscriptionPlan` throws `SubscriptionError` with the code
`renewal-in-progress`. A subscription canceled at once before its invoice exists is not
charged for the period, and its charge closes.

### A charge with an unknown payment

Billing calls the provider while it creates the payment document. When the run stops between
that call and the insert, the payment may exist at the provider without a document. A webhook
for it is ignored, and billing cannot look it up by anything the plugin stored. Starting a
second payment could charge the customer twice, so the plugin does not start one.

Such a charge stays at `renewalCharge: 'unknown'`. The subscription keeps its status and its
period, and every run lists it in `failed` with an error that names the invoice. To find these
subscriptions:

```typescript
const { docs } = await payload.find({
  collection: 'subscriptions',
  where: { renewalCharge: { equals: 'unknown' } },
})
```

For each one, look up the payment of the invoice in the provider's dashboard:

1. If the provider has a paid payment for it, set the invoice's status to `paid`. The next run
   closes the charge.
2. If the provider has no payment for it, set the invoice's status to `void`. The next run
   creates another invoice for the period and charges it.

A run looks at an unknown charge at most once every 10 minutes, so the change shows within 10
minutes and one run. When a payment document for the invoice is stored after all, the next run
that looks finishes the charge with it.

A run that stops after it started the payment and before billing called the provider also ends
at `unknown`, because the plugin cannot tell the two cases apart. The provider then has no
payment, and step 2 applies.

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
