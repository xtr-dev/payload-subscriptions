import type { CollectionAfterChangeHook, PayloadRequest } from 'payload'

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

/** Tells the host about a status change, after the commit. */
export const onSubscriptionChange: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
  const { onStatusChange } = runtimeOf(req.payload).hooks
  if (onStatusChange && previousDoc?.status && previousDoc.status !== doc.status) {
    await afterCommit(req.payload, req, 'onStatusChange', () =>
      onStatusChange({ previousStatus: previousDoc.status, subscription: doc as Subscription }),
    )
  }
  return doc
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
    await afterCommit(req.payload, req, 'onRenewal', () => onRenewal({ invoice: { id: invoice }, payment, subscription: updated }))
  }
}

const onFailed = async (req: PayloadRequest, subscription: Subscription, payment: BillingPayment, period: { end: Date; start: Date }) => {
  // The first payment failed or was canceled: the subscription never began.
  if (subscription.status === 'incomplete') {
    await update(req, subscription, { endedAt: new Date().toISOString(), status: 'canceled' })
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
