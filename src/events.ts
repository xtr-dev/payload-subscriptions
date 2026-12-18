import type { CollectionAfterChangeHook, PayloadRequest } from 'payload'

import type { BillingPayment, Subscription } from './types.js'

import { runtimeOf } from './runtime.js'
import { idOf } from './types.js'
import { asPlugin } from './write.js'

const SETTLED_BAD = new Set(['canceled', 'failed'])

const update = (req: PayloadRequest, subscription: Subscription, data: Record<string, unknown>) =>
  req.payload.update({
    id: subscription.id,
    collection: runtimeOf(req.payload).subscriptions,
    context: asPlugin(),
    data: data as never,
    overrideAccess: true,
    req,
  })

/** The payment's period, or `null` when it has none. */
const periodOf = (payment: BillingPayment) => {
  const { end, start } = payment.subscriptionPeriod ?? {}
  return start && end ? { end: new Date(end), start: new Date(start) } : null
}

const sameInstant = (left: null | string | undefined, right: Date) => Boolean(left) && new Date(left!).getTime() === right.getTime()

/**
 * Moves a subscription when one of its payments changes. Runs in the transaction of the
 * write that changed the payment (a provider webhook, the test provider's page, a renewal),
 * so a failure here makes that write fail and the provider send its webhook again.
 *
 * Each move checks the subscription's state first, so a webhook that arrives twice, or late,
 * moves nothing the second time.
 */
export const onPaymentChange: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
  const payment = doc as BillingPayment
  const subscriptionId = idOf(payment.subscription)
  if (subscriptionId === null) {
    return doc
  }
  const before = previousDoc as BillingPayment | undefined
  const found = await req.payload.find({
    collection: runtimeOf(req.payload).subscriptions,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: { id: { equals: subscriptionId } },
  })
  const subscription = found.docs[0] as unknown as Subscription | undefined
  if (!subscription) {
    return doc
  }

  // The payment method a first payment saved, which the renewals charge.
  const mandateId = payment.recurring?.mandateId
  if (payment.recurring?.mode === 'first' && mandateId && mandateId !== subscription.providerIds?.mandateId) {
    await update(req, subscription, { providerIds: { customerId: payment.recurring?.customerId ?? null, mandateId } })
  }

  const period = periodOf(payment)
  const statusChanged = before?.status !== payment.status
  if (!statusChanged || !period) {
    return doc
  }

  if (payment.status === 'succeeded') {
    await onSucceeded(req, subscription, payment, period)
  } else if (SETTLED_BAD.has(payment.status)) {
    await onFailed(req, subscription, payment, period)
  }
  return doc
}

const onSucceeded = async (req: PayloadRequest, subscription: Subscription, _payment: BillingPayment, period: { end: Date; start: Date }) => {
  // A payment for the current period: the first payment, a renewal, or a payment of an open
  // renewal invoice after a failure. The period is paid; retries stop.
  if (subscription.status !== 'canceled' && sameInstant(subscription.currentPeriodStart, period.start)) {
    await update(req, subscription, {
      dunning: { attempts: 0, invoice: null, lastFailure: null, nextAttemptAt: null },
      status: 'active',
    })
  }
}

const onFailed = async (req: PayloadRequest, subscription: Subscription, payment: BillingPayment, period: { end: Date; start: Date }) => {
  if (!sameInstant(subscription.currentPeriodStart, period.start)) {
    return
  }
  // The first payment failed or was canceled: the subscription never began.
  if (subscription.status === 'incomplete') {
    await update(req, subscription, { endedAt: new Date().toISOString(), status: 'canceled' })
    return
  }
  // A renewal failed: the period has begun unpaid.
  if (subscription.status === 'active' || subscription.status === 'trialing' || subscription.status === 'past_due') {
    await update(req, subscription, {
      dunning: {
        attempts: (subscription.dunning?.attempts ?? 0) + 1,
        invoice: idOf(payment.invoice),
        lastFailure: `Payment ${String(payment.id)} ${payment.status}`,
        nextAttemptAt: subscription.dunning?.nextAttemptAt ?? null,
      },
      status: 'past_due',
    })
  }
}
