import type { Payload, PayloadRequest } from 'payload'

import type { BillingPayment, Ref, Subscription } from '../types.js'

import { SubscriptionError } from '../errors.js'
import { periodEnd } from '../period.js'
import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'
import { asPlugin } from '../write.js'
import { chargePeriod } from './charge.js'
import { readPrice } from './read.js'

export interface CreateSubscriptionArgs {
  /** When the subscription starts. Now by default. */
  at?: Date
  /** Copied onto every invoice. Required by billing unless it has `customerRelationSlug`. */
  billingAddress?: Record<string, unknown>
  /** The customer document, with the plugin's `customerCollection` option. */
  customer?: Ref
  /** Copied onto every invoice: `name` and `email` at least. */
  customerInfo?: Record<string, unknown>
  metadata?: unknown
  /** The price to subscribe to. It must be active. */
  price: Ref
  /** A billing provider that can save payment methods. */
  provider: string
  quantity?: number
  /** Where the customer goes after the first payment, as on billing payments. */
  redirectUrl?: string
  /** Pass the request to run in its transaction. */
  req?: PayloadRequest
}

export interface CreateSubscriptionResult {
  /** Where to send the customer for the first payment. `null` during a trial. */
  checkoutUrl: null | string
  invoice: null | Record<string, unknown>
  payment: BillingPayment | null
  subscription: Subscription
}

/**
 * Starts a subscription. Without a trial it creates the invoice for the first period and a
 * first payment that saves the payment method; the subscription is `incomplete` until that
 * payment succeeds, and then `active`. With `trialDays` on the price it is `trialing` until
 * the trial ends, and nothing is charged now.
 */
export const createSubscription = async (payload: Payload, args: CreateSubscriptionArgs): Promise<CreateSubscriptionResult> => {
  const runtime = runtimeOf(payload)
  const price = await readPrice(payload, args.price, args.req)
  if (price.active === false) {
    throw new SubscriptionError('price-inactive', `Price ${String(price.id)} takes no new subscriptions`)
  }
  const start = args.at ?? new Date()
  const quantity = args.quantity ?? 1
  const trialDays = price.trialDays ?? 0
  const customer = idOf(args.customer)

  const base = {
    billingAddress: args.billingAddress,
    ...(customer !== null ? { customer } : {}),
    customerInfo: args.customerInfo,
    currentPeriodStart: start.toISOString(),
    metadata: args.metadata,
    price: price.id,
    provider: args.provider,
    quantity,
  }

  if (trialDays > 0) {
    const trialEnd = periodEnd(start, { interval: 'day', intervalCount: trialDays }, 1, runtime.timeZone)
    const subscription = (await payload.create({
      collection: runtime.subscriptions,
      context: asPlugin(),
      data: { ...base, billingAnchor: trialEnd.toISOString(), currentPeriodEnd: trialEnd.toISOString(), periodNumber: 0, status: 'trialing', trialEnd: trialEnd.toISOString() } as never,
      overrideAccess: true,
      req: args.req,
    })) as unknown as Subscription
    return { checkoutUrl: null, invoice: null, payment: null, subscription }
  }

  const end = periodEnd(start, price, 1, runtime.timeZone)
  const subscription = (await payload.create({
    collection: runtime.subscriptions,
    context: asPlugin(),
    data: { ...base, billingAnchor: start.toISOString(), currentPeriodEnd: end.toISOString(), periodNumber: 1, status: 'incomplete' } as never,
    overrideAccess: true,
    req: args.req,
  })) as unknown as Subscription
  let charge
  try {
    charge = await chargePeriod(payload, {
      mode: 'first',
      period: { end, start },
      price,
      quantity,
      redirectUrl: args.redirectUrl,
      req: args.req,
      subscription,
    })
  } catch (error) {
    // The first payment could not be started (the provider refused it, for example): the
    // subscription never began.
    await payload.update({
      id: subscription.id,
      collection: runtime.subscriptions,
      context: asPlugin(),
      data: { endedAt: new Date().toISOString(), status: 'canceled' } as never,
      overrideAccess: true,
      req: args.req,
    })
    throw error
  }
  const { invoice, payment } = charge
  return { checkoutUrl: payment.checkoutUrl ?? null, invoice, payment, subscription }
}
