import type { CollectionAfterChangeHook, Payload, PayloadRequest } from 'payload'

import { deferUntilCommitted } from '@xtr-dev/payload-tx'

import type { SubscriptionStatus } from './collections/subscriptions.js'
import type { BillingPayment, Subscription } from './types.js'

import { afterCommit } from './afterCommit.js'
import { recordFailure } from './dunning.js'
import { reportPlanChange } from './functions/manage.js'
import { runtimeOf } from './runtime.js'
import { idOf } from './types.js'
import { asPlugin } from './write.js'

const SETTLED_BAD = new Set(['canceled', 'failed'])

const update = async (req: PayloadRequest, subscription: Subscription, data: Record<string, unknown>) =>
  (await req.payload.update({
    id: subscription.id,
    collection: runtimeOf(req.payload).subscriptions,
    context: asPlugin(),
    data: data as never,
    overrideAccess: true,
    req,
  })) as unknown as Subscription

/** The payment's period, or `null` when it has none. */
const periodOf = (payment: BillingPayment) => {
  const { end, start } = payment.subscriptionPeriod ?? {}
  return start && end ? { end: new Date(end), start: new Date(start) } : null
}

const sameInstant = (left: null | string | undefined, right: Date) => Boolean(left) && new Date(left!).getTime() === right.getTime()

/**
 * Tells the host about a status change, after the commit. Every write that changes a status
 * calls this exactly once: the collection's `afterChange` hook for writes through Payload, and
 * the plugin itself for the atomic writes that bypass Payload's hooks (see `renewals.ts`).
 */
export const reportStatusChange = async (
  payload: Payload,
  subscription: Subscription,
  previousStatus: SubscriptionStatus,
  req?: PayloadRequest,
): Promise<void> => {
  const { onStatusChange } = runtimeOf(payload).hooks
  if (onStatusChange && previousStatus !== subscription.status) {
    await afterCommit(payload, req, 'onStatusChange', (hostReq) => onStatusChange({ payload, previousStatus, req: hostReq, subscription }))
  }
}

export const onSubscriptionChange: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
  if (previousDoc?.status) {
    await reportStatusChange(req.payload, doc as Subscription, previousDoc.status, req)
  }
  return doc
}

/** Voids an invoice that is still open, so a customer is not shown a bill nobody will collect. */
const voidIfOpen = async (req: PayloadRequest, invoiceId: null | number | string) => {
  if (invoiceId === null) {
    return
  }
  const { invoices } = runtimeOf(req.payload)
  const invoice = (await req.payload.find({ collection: invoices, depth: 0, limit: 1, overrideAccess: true, req, where: { id: { equals: invoiceId } } }))
    .docs[0] as unknown as { status?: string } | undefined
  if (invoice?.status === 'open') {
    await req.payload.update({ id: invoiceId, collection: invoices, context: asPlugin(), data: { status: 'void' } as never, overrideAccess: true, req })
  }
}

/** The idempotency key of the refund of a payment that succeeded for an ended subscription. */
const latePaymentRefundKey = (paymentId: number | string) => `subscription-late-payment-${String(paymentId)}`

/**
 * Refunds a payment that succeeded after its subscription had ended: the customer still had
 * the checkout open after the first payment failed, or paid an open invoice after the
 * subscription was canceled. Nothing is given for the money, so it goes back in full.
 *
 * Billing's `refundPayment` must not run inside the transaction that stored the payment's
 * status: it commits its refund before it asks the provider, and would wait on the payment row
 * this transaction holds. It runs after the commit, or at once without a transaction. The
 * idempotency key makes a webhook that arrives twice refund once. A refund that fails (always
 * with Stripe, which billing cannot refund through) is logged as an error for the host to
 * refund by hand.
 */
const refundLatePayment = async (req: PayloadRequest, subscription: Subscription, payment: BillingPayment) => {
  const { payload } = req
  payload.logger.warn(`[subscriptions] Payment ${String(payment.id)} succeeded for subscription ${String(subscription.id)}, which has ended; refunding it`)
  const work = async () => {
    try {
      // Imported when needed, so this module loads before billing has initialized.
      const { refundPayment } = await import('@xtr-dev/payload-billing')
      await refundPayment(payload, {
        description: `Subscription ${String(subscription.id)} had ended before this payment succeeded`,
        idempotencyKey: latePaymentRefundKey(payment.id),
        paymentId: payment.id as never,
        reason: 'other',
      })
    } catch (error) {
      payload.logger.error(
        `[subscriptions] The refund of payment ${String(payment.id)} for ended subscription ${String(subscription.id)} failed; refund it by hand: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  const deferral = await deferUntilCommitted(payload, req, work)
  if (deferral.status === 'no-transaction') {
    await work()
  } else if (deferral.status === 'transaction-ended') {
    payload.logger.error(`[subscriptions] Payment ${String(payment.id)} for ended subscription ${String(subscription.id)} was not refunded: the transaction ended first; refund it by hand`)
  }
}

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
  let subscription = found.docs[0] as unknown as Subscription | undefined
  if (!subscription) {
    return doc
  }

  // The payment method a first payment saved, which the renewals charge.
  const mandateId = payment.recurring?.mandateId
  if (payment.recurring?.mode === 'first' && mandateId && mandateId !== subscription.providerIds?.mandateId) {
    subscription = await update(req, subscription, { providerIds: { customerId: payment.recurring?.customerId ?? null, mandateId } })
  }

  const period = periodOf(payment)
  if (before?.status === payment.status || !period || !sameInstant(subscription.currentPeriodStart, period.start)) {
    return doc
  }

  // The payment of a plan change now: the plan switches when it succeeds, and nothing
  // changes when it fails. The subscription's status is not the payment's business.
  const upgradeInvoice = idOf(subscription.pendingUpgrade?.invoice)
  if (upgradeInvoice !== null && String(upgradeInvoice) === String(idOf(payment.invoice))) {
    await onUpgradePayment(req, subscription, payment)
    return doc
  }

  if (payment.status === 'succeeded') {
    await onSucceeded(req, subscription, payment)
  } else if (SETTLED_BAD.has(payment.status)) {
    await onFailed(req, subscription, payment, period)
  }
  return doc
}

const onSucceeded = async (req: PayloadRequest, subscription: Subscription, payment: BillingPayment) => {
  // A payment for the current period: the first payment, a renewal, a retry, or a payment of
  // an open renewal invoice. The period is paid; retries stop.
  if (subscription.status === 'canceled') {
    await refundLatePayment(req, subscription, payment)
    return
  }
  const wasFirst = subscription.status === 'incomplete'
  const updated = await update(req, subscription, {
    dunning: { attempts: 0, firstFailedAt: null, invoice: null, lastFailure: null, nextAttemptAt: null },
    status: 'active',
  })
  const { onRenewal } = runtimeOf(req.payload).hooks
  const invoice = idOf(payment.invoice)
  if (onRenewal && !wasFirst && invoice !== null) {
    await afterCommit(req.payload, req, 'onRenewal', (hostReq) =>
      onRenewal({ invoice: { id: invoice }, payload: req.payload, payment, req: hostReq, subscription: updated }),
    )
  }
}

const onFailed = async (req: PayloadRequest, subscription: Subscription, payment: BillingPayment, period: { end: Date; start: Date }) => {
  // The first payment failed or was canceled: the subscription never began, and its first
  // invoice will not be paid. A late success of this payment is refunded (`onSucceeded`).
  if (subscription.status === 'incomplete') {
    await update(req, subscription, { endedAt: new Date().toISOString(), status: 'canceled' })
    await voidIfOpen(req, idOf(payment.invoice))
    return
  }
  // A renewal or a retry failed: the period has begun unpaid. The retries are scheduled from
  // the first failure, which counts as no earlier than the start of the period.
  if (subscription.status === 'active' || subscription.status === 'trialing' || subscription.status === 'past_due') {
    const now = new Date()
    await recordFailure(
      req.payload,
      subscription,
      {
        at: now > period.start ? now : period.start,
        invoice: idOf(payment.invoice),
        payment,
        reason: `Payment ${String(payment.id)} ${payment.status}`,
      },
      req,
    )
  }
}

const onUpgradePayment = async (req: PayloadRequest, subscription: Subscription, payment: BillingPayment) => {
  const cleared = { pendingUpgrade: { invoice: null, price: null, quantity: null } }
  if (payment.status === 'succeeded' && subscription.status !== 'canceled') {
    const to = subscription.pendingUpgrade!
    const updated = await update(req, subscription, {
      ...cleared,
      pendingChange: { price: null, quantity: null },
      price: idOf(to.price),
      quantity: to.quantity ?? subscription.quantity,
    })
    await reportPlanChange(req.payload, updated, { price: subscription.price, quantity: subscription.quantity }, req)
  } else if (payment.status === 'succeeded' || SETTLED_BAD.has(payment.status)) {
    await update(req, subscription, cleared)
    if (payment.status === 'succeeded') {
      // The plan change was paid after the subscription ended: no plan is given for it.
      await refundLatePayment(req, subscription, payment)
    }
    if (SETTLED_BAD.has(payment.status)) {
      const invoice = idOf(payment.invoice)
      if (invoice !== null) {
        await req.payload.update({
          id: invoice,
          collection: runtimeOf(req.payload).invoices,
          context: asPlugin(),
          data: { status: 'void' } as never,
          overrideAccess: true,
          req,
        })
      }
    }
  }
}
