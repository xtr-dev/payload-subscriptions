import type { Payload, PayloadRequest } from 'payload'

import type { BillingPayment, Subscription } from './types.js'

import { afterCommit } from './afterCommit.js'
import { runtimeOf } from './runtime.js'
import { asPlugin } from './write.js'

const DAY = 24 * 60 * 60 * 1000

export interface Failure {
  /** When the failure counts as happening: the retries are scheduled from the first one. */
  at: Date
  invoice: null | number | string
  payment: BillingPayment | null
  reason: string
}

/**
 * Records a failed payment of a period that has begun: one more attempt, the next one on the
 * retry schedule, and `past_due`; or, when the schedule has run out, the status of
 * `whenRetriesRunOut` and the invoice `uncollectible`. Tells the host after the commit.
 */
export const recordFailure = async (
  payload: Payload,
  subscription: Subscription,
  failure: Failure,
  req?: PayloadRequest,
  /** More fields of the subscription to write in the same update. */
  alsoSet: Record<string, unknown> = {},
): Promise<void> => {
  const runtime = runtimeOf(payload)
  const attempts = (subscription.dunning?.attempts ?? 0) + 1
  const firstFailedAt = subscription.dunning?.firstFailedAt ? new Date(subscription.dunning.firstFailedAt) : failure.at
  const retryDays = runtime.retrySchedule[attempts - 1]
  const nextAttemptAt = retryDays === undefined ? null : new Date(firstFailedAt.getTime() + retryDays * DAY)
  const exhausted = nextAttemptAt === null
  const status = exhausted ? runtime.whenRetriesRunOut : 'past_due'

  const updated = (await payload.update({
    id: subscription.id,
    collection: runtime.subscriptions,
    context: asPlugin(),
    data: {
      dunning: {
        attempts,
        firstFailedAt: firstFailedAt.toISOString(),
        invoice: failure.invoice,
        lastFailure: failure.reason,
        nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
      },
      ...(status === 'canceled' ? { endedAt: new Date().toISOString() } : {}),
      ...alsoSet,
      status,
    } as never,
    overrideAccess: true,
    req,
  })) as unknown as Subscription
  if (exhausted && failure.invoice !== null) {
    await payload.update({
      id: failure.invoice,
      collection: runtime.invoices,
      context: asPlugin(),
      data: { status: 'uncollectible' } as never,
      overrideAccess: true,
      req,
    })
  }
  const { onPaymentFailed } = runtime.hooks
  if (onPaymentFailed && failure.payment) {
    const payment = failure.payment
    await afterCommit(payload, req, 'onPaymentFailed', (hostReq) =>
      onPaymentFailed({ payload, req: hostReq, actionUrl: payment.checkoutUrl ?? null, nextAttemptAt, payment, subscription: updated }),
    )
  }
}
