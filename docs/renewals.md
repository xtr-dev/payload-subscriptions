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
