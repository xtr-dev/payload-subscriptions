import type { Payload, PayloadRequest } from 'payload'

import { claimUpdate } from '@xtr-dev/payload-tx'

import type { Proration } from '../prorate.js'
import type { BillingPayment, Price, Ref, Subscription } from '../types.js'

import { afterCommit } from '../afterCommit.js'
import { SubscriptionError } from '../errors.js'
import { prorate } from '../prorate.js'
import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'
import { asPlugin } from '../write.js'
import { createPeriodPayment } from './charge.js'
import { readPrice, readSubscription } from './read.js'

const write = async (payload: Payload, subscription: Subscription, data: Record<string, unknown>, req?: PayloadRequest) =>
  (await payload.update({
    id: subscription.id,
    collection: runtimeOf(payload).subscriptions,
    context: asPlugin(),
    data: data as never,
    overrideAccess: true,
    req,
  })) as unknown as Subscription

/**
 * Claims the subscription for one change: of a change and a renewal or retry that read the
 * same subscription, one goes ahead and the other finds the counter moved.
 */
const claim = async (payload: Payload, subscription: Subscription, req?: PayloadRequest) => {
  const sequence = subscription.renewalSequence ?? 0
  const claimed = await claimUpdate(payload, {
    id: subscription.id,
    collection: runtimeOf(payload).subscriptions,
    onlyIf: { renewalSequence: sequence },
    req,
    set: { renewalSequence: sequence + 1 },
  })
  if (!claimed) {
    throw new SubscriptionError('renewal-in-progress', `Subscription ${String(subscription.id)} is being renewed or changed; try again`)
  }
  return { ...subscription, renewalSequence: sequence + 1 }
}

/** Tells the host about a plan change, after the commit. */
export const reportPlanChange = async (
  payload: Payload,
  subscription: Subscription,
  from: { price: Ref; quantity: number },
  req?: PayloadRequest,
) => {
  const { onPlanChange } = runtimeOf(payload).hooks
  if (onPlanChange) {
    await afterCommit(payload, req, 'onPlanChange', (hostReq) =>
      onPlanChange({
        payload,
        req: hostReq,
        at: new Date(),
        from: { price: idOf(from.price)!, quantity: from.quantity },
        subscription,
        to: { price: idOf(subscription.price)!, quantity: subscription.quantity },
      }),
    )
  }
}

export interface CancelSubscriptionOptions {
  /** `periodEnd` (the default) charges nothing more and ends the subscription at the end of its period. `now` ends it at once. */
  at?: 'now' | 'periodEnd'
  req?: PayloadRequest
}

/**
 * Cancels a subscription. At the period end by default: it stays as it is until then, and
 * `resumeSubscription` withdraws the cancellation. `now` ends it at once and stops the retries
 * of a failed renewal; a refund of the unused time is the host's choice, with `prorate` and
 * billing's `refundPayment`.
 */
export const cancelSubscription = async (payload: Payload, id: Ref, options: CancelSubscriptionOptions = {}): Promise<Subscription> => {
  const subscription = await readSubscription(payload, id, options.req)
  if (subscription.status === 'canceled') {
    throw new SubscriptionError('wrong-status', `Subscription ${String(subscription.id)} has ended`)
  }
  const claimed = await claim(payload, subscription, options.req)
  const now = new Date().toISOString()
  if ((options.at ?? 'periodEnd') === 'now' || subscription.status === 'incomplete' || subscription.status === 'unpaid') {
    return write(
      payload,
      claimed,
      {
        canceledAt: now,
        dunning: { ...subscription.dunning, nextAttemptAt: null },
        endedAt: now,
        status: 'canceled',
      },
      options.req,
    )
  }
  return write(payload, claimed, { cancelAtPeriodEnd: true, canceledAt: now }, options.req)
}

/** Withdraws a cancellation at the period end, as long as the period has not ended. */
export const resumeSubscription = async (payload: Payload, id: Ref, options: { req?: PayloadRequest } = {}): Promise<Subscription> => {
  const subscription = await readSubscription(payload, id, options.req)
  if (subscription.status === 'canceled' || !subscription.cancelAtPeriodEnd) {
    throw new SubscriptionError('wrong-status', `Subscription ${String(subscription.id)} has no cancellation to withdraw`)
  }
  const claimed = await claim(payload, subscription, options.req)
  return write(payload, claimed, { cancelAtPeriodEnd: false, canceledAt: null }, options.req)
}

export interface ChangeSubscriptionPlanOptions {
  /**
   * `now` changes the plan at once: an upgrade charges the difference for the rest of the
   * period, a downgrade returns the credit for the host to handle. `periodEnd` waits for the
   * next renewal. By default an upgrade is `now` and anything else `periodEnd`.
   */
  at?: 'now' | 'periodEnd'
  /** The moment of the change. Now by default; for tests and to show a quote. */
  now?: Date
  price: Ref
  quantity?: number
  /** Where the customer goes after paying, when the bank asks them to confirm. */
  redirectUrl?: string
  req?: PayloadRequest
}

export interface ChangeSubscriptionPlanResult {
  /** Whether the subscription is on the new plan now. */
  applied: boolean
  at: 'now' | 'periodEnd'
  /** Where the customer pays the difference, when they have to. */
  checkoutUrl: null | string
  /** The invoice for the difference, when there is one. */
  invoice: null | { amount: number; id: number | string }
  payment: BillingPayment | null
  /** The calculation of a change now. `null` for a change at the period end. */
  proration: null | Proration
  subscription: Subscription
}

/**
 * Moves an active subscription to another price or quantity.
 *
 * - At the period end: stored as `pendingChange`, applied by the renewal. The current price
 *   asked for again withdraws a waiting change.
 * - Now, with something to pay: an invoice with the new price for the rest of the period and a
 *   credit line for the unused time of the current one, and a payment of the saved payment
 *   method. The subscription switches when that payment succeeds; the period end does not
 *   change. A failed payment changes nothing.
 * - Now, with nothing to pay (the same amount, or a downgrade asked for now): the switch is
 *   immediate, and `proration.creditLeft` is the credit for the host to handle.
 *
 * Only prices of the same currency, and for a change now of the same interval, can be
 * changed between.
 */
export const changeSubscriptionPlan = async (payload: Payload, id: Ref, options: ChangeSubscriptionPlanOptions): Promise<ChangeSubscriptionPlanResult> => {
  const subscription = await readSubscription(payload, id, options.req)
  if (subscription.status !== 'active') {
    throw new SubscriptionError('wrong-status', `Only an active subscription can change its plan; this one is ${subscription.status}`)
  }
  if (subscription.renewalCharge) {
    // The renewal applies `pendingChange` from its step `plan`; a change in between would
    // give the period another price than the one its end was calculated with.
    throw new SubscriptionError('renewal-in-progress', `Subscription ${String(subscription.id)} is being renewed; try again`)
  }
  if (idOf(subscription.pendingUpgrade?.invoice) !== null) {
    throw new SubscriptionError('change-in-progress', `Subscription ${String(subscription.id)} waits for the payment of an earlier change`)
  }
  const current = await readPrice(payload, subscription.price, options.req)
  const next = await readPrice(payload, options.price, options.req)
  const quantity = options.quantity ?? 1
  if (next.active === false && String(next.id) !== String(current.id)) {
    throw new SubscriptionError('price-inactive', `Price ${String(next.id)} takes no new subscriptions`)
  }
  if (next.currency !== current.currency) {
    throw new SubscriptionError('price-mismatch', `Price ${String(next.id)} is in ${next.currency}, the subscription in ${current.currency}`)
  }
  const sameLength = next.interval === current.interval && next.intervalCount === current.intervalCount
  const fromAmount = current.amount * subscription.quantity
  const toAmount = next.amount * quantity
  const at = options.at ?? (sameLength && toAmount > fromAmount ? 'now' : 'periodEnd')
  if (at === 'now' && !sameLength) {
    throw new SubscriptionError('price-mismatch', 'A change to a price with another interval can only take effect at the period end')
  }

  const claimed = await claim(payload, subscription, options.req)

  if (at === 'periodEnd') {
    const withdraw = String(next.id) === String(current.id) && quantity === subscription.quantity
    const updated = await write(payload, claimed, { pendingChange: withdraw ? { price: null, quantity: null } : { price: next.id, quantity } }, options.req)
    return { applied: false, at, checkoutUrl: null, invoice: null, payment: null, proration: null, subscription: updated }
  }

  const proration = prorate({
    at: options.now ?? new Date(),
    currency: current.currency,
    from: { amount: fromAmount, label: current.name, ...taxOf(current) },
    period: { end: subscription.currentPeriodEnd!, start: subscription.currentPeriodStart! },
    timeZone: runtimeOf(payload).timeZone,
    to: { amount: toAmount, label: next.name, ...taxOf(next) },
  })

  if (proration.amountDue === 0) {
    const updated = await write(payload, claimed, { pendingChange: { price: null, quantity: null }, price: next.id, quantity }, options.req)
    await reportPlanChange(payload, updated, { price: current.id, quantity: subscription.quantity }, options.req)
    return { applied: true, at, checkoutUrl: null, invoice: null, payment: null, proration, subscription: updated }
  }

  return chargeUpgrade(payload, { claimed, current, next, options, proration, quantity, subscription })
}

const taxOf = (price: Price) => ({
  ...(typeof price.taxRate === 'number' ? { taxRate: price.taxRate } : {}),
  ...(price.taxCategory ? { taxCategory: price.taxCategory } : {}),
})

const chargeUpgrade = async (
  payload: Payload,
  args: {
    claimed: Subscription
    current: Price
    next: Price
    options: ChangeSubscriptionPlanOptions
    proration: Proration
    quantity: number
    subscription: Subscription
  },
): Promise<ChangeSubscriptionPlanResult> => {
  const runtime = runtimeOf(payload)
  const { claimed, next, options, proration, quantity, subscription } = args
  const period = { end: new Date(subscription.currentPeriodEnd!), start: new Date(subscription.currentPeriodStart!) }
  const customer = idOf(subscription.customer)
  const invoice = (await payload.create({
    collection: runtime.invoices,
    context: asPlugin(),
    data: {
      billingAddress: subscription.billingAddress ?? undefined,
      currency: next.currency,
      ...(customer !== null ? { customer } : {}),
      customerInfo: subscription.customerInfo ?? undefined,
      items: proration.lines.map(({ kind: _kind, ...line }) => line),
      pricesIncludeTax: next.pricesIncludeTax === true,
      status: 'open',
      subscription: subscription.id,
      subscriptionPeriod: { end: period.end.toISOString(), start: period.start.toISOString() },
    } as never,
    overrideAccess: true,
    req: options.req,
  })) as unknown as { amount: number; id: number | string; number?: unknown }

  // Noted before the payment is created: a payment that succeeds at once (a saved card)
  // switches the plan in its own hook, which reads this.
  await write(payload, claimed, { pendingUpgrade: { invoice: invoice.id, price: next.id, quantity } }, options.req)

  let payment: BillingPayment
  try {
    payment = await createPeriodPayment(payload, {
      invoice,
      mode: subscription.providerIds?.mandateId ? 'renewal' : 'first',
      period,
      price: next,
      redirectUrl: options.redirectUrl,
      req: options.req,
      subscription: claimed,
    })
  } catch (error) {
    await payload.update({ id: invoice.id, collection: runtime.invoices, context: asPlugin(), data: { status: 'void' } as never, overrideAccess: true, req: options.req })
    await write(payload, claimed, { pendingUpgrade: { invoice: null, price: null, quantity: null } }, options.req)
    throw error
  }
  const updated = await readSubscription(payload, subscription.id, options.req)
  return {
    applied: String(idOf(updated.price)) === String(next.id) && updated.quantity === quantity,
    at: 'now',
    checkoutUrl: payment.status === 'pending' ? (payment.checkoutUrl ?? null) : null,
    invoice,
    payment,
    proration,
    subscription: updated,
  }
}

export interface SubscriptionStatusResult {
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: Date | null
  /**
   * Whether the customer has what they pay for: a subscription that is trialing, active, or
   * past due while its retries run. Hosts with stricter rules read `status` instead.
   */
  entitled: boolean
  status: Subscription['status']
}

const ENTITLED = new Set(['active', 'past_due', 'trialing'])

/** The facts a host needs to give or refuse access. */
export const getSubscriptionStatus = async (payload: Payload, id: Ref, options: { req?: PayloadRequest } = {}): Promise<SubscriptionStatusResult> => {
  const subscription = await readSubscription(payload, id, options.req)
  return {
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd === true,
    currentPeriodEnd: subscription.currentPeriodEnd ? new Date(subscription.currentPeriodEnd) : null,
    entitled: ENTITLED.has(subscription.status),
    status: subscription.status,
  }
}

/**
 * A payment of a past due or unpaid subscription's open invoice that the customer makes
 * through the provider's checkout page. It saves the payment method they use there, which
 * the renewals charge from then on: this is how a customer replaces a card that failed.
 * When it succeeds, the subscription is active again.
 */
export const payOpenInvoice = async (payload: Payload, id: Ref, options: { redirectUrl?: string; req?: PayloadRequest } = {}): Promise<BillingPayment> => {
  const runtime = runtimeOf(payload)
  const subscription = await readSubscription(payload, id, options.req)
  const invoiceId = idOf(subscription.dunning?.invoice)
  if ((subscription.status !== 'past_due' && subscription.status !== 'unpaid') || invoiceId === null) {
    throw new SubscriptionError('wrong-status', `Subscription ${String(subscription.id)} has no open invoice to pay`)
  }
  const invoice = (await payload.findByID({ id: invoiceId, collection: runtime.invoices, depth: 0, overrideAccess: true, req: options.req })) as unknown as {
    amount: number
    id: number | string
    number?: unknown
    status: string
    subscriptionPeriod?: { end?: string; start?: string }
  }
  if (invoice.status === 'uncollectible') {
    await payload.update({ id: invoice.id, collection: runtime.invoices, context: asPlugin(), data: { status: 'open' } as never, overrideAccess: true, req: options.req })
  }
  const price = await readPrice(payload, subscription.price, options.req)
  return createPeriodPayment(payload, {
    invoice,
    mode: 'first',
    period: {
      end: new Date(invoice.subscriptionPeriod?.end ?? subscription.currentPeriodEnd!),
      start: new Date(invoice.subscriptionPeriod?.start ?? subscription.currentPeriodStart!),
    },
    price,
    redirectUrl: options.redirectUrl,
    req: options.req,
    subscription,
  })
}
