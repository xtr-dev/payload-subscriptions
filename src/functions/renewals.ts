import type { Payload } from 'payload'

import { claimUpdate } from '@xtr-dev/payload-tx'

import type { Price, Subscription } from '../types.js'

import { periodEnd } from '../period.js'
import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'
import { asPlugin } from '../write.js'
import { chargePeriod } from './charge.js'
import { readPrice } from './read.js'

export interface RunRenewalsOptions {
  /** At most this many subscriptions per run. Default 100. */
  limit?: number
  /** The moment the run counts as. Now by default; for tests and scripts. */
  now?: Date
}

export interface RunRenewalsResult {
  /** Subscriptions that ended because they were canceled at the period end. */
  ended: Array<Subscription['id']>
  /** Subscriptions whose renewal threw, with the error. They are tried again by the next run. */
  failed: Array<{ error: string; subscriptionId: Subscription['id'] }>
  /** Subscriptions for which a renewal was charged (whatever its outcome). */
  renewed: Array<Subscription['id']>
  /** Subscriptions another run renewed first. */
  skipped: Array<Subscription['id']>
}

type Outcome = 'ended' | 'renewed' | 'skipped'

/**
 * Renews every subscription whose period has ended: `active` and `trialing` ones with a
 * `currentPeriodEnd` at or before `now`. One period per subscription per run; a subscription
 * that missed several periods is renewed by the following runs, one period each.
 *
 * Safe to run on several servers at once: each subscription is claimed with one atomic update
 * of its `renewalSequence` before anything is charged, and a run that loses the claim skips it.
 */
export const runRenewals = async (payload: Payload, options: RunRenewalsOptions = {}): Promise<RunRenewalsResult> => {
  const runtime = runtimeOf(payload)
  const now = options.now ?? new Date()
  const due = await payload.find({
    collection: runtime.subscriptions,
    depth: 0,
    limit: options.limit ?? 100,
    overrideAccess: true,
    pagination: false,
    sort: 'currentPeriodEnd',
    where: { and: [{ status: { in: ['active', 'trialing'] } }, { currentPeriodEnd: { less_than_equal: now.toISOString() } }] },
  })
  const result: RunRenewalsResult = { ended: [], failed: [], renewed: [], skipped: [] }
  for (const doc of due.docs) {
    const subscription = doc as unknown as Subscription
    try {
      const outcome: Outcome = await renew(payload, subscription)
      result[outcome].push(subscription.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      payload.logger.error(`[subscriptions] Renewal of subscription ${String(subscription.id)} failed: ${message}`)
      result.failed.push({ error: message, subscriptionId: subscription.id })
    }
  }
  return result
}

const renew = async (payload: Payload, subscription: Subscription): Promise<Outcome> => {
  const runtime = runtimeOf(payload)
  const sequence = subscription.renewalSequence ?? 0
  const periodNumber = subscription.periodNumber ?? 0
  const currentEnd = new Date(subscription.currentPeriodEnd!)

  if (subscription.cancelAtPeriodEnd) {
    const claimed = await claimUpdate(payload, {
      id: subscription.id,
      collection: runtime.subscriptions,
      onlyIf: { renewalSequence: sequence },
      set: { endedAt: currentEnd, renewalSequence: sequence + 1, status: 'canceled' },
    })
    return claimed ? 'ended' : 'skipped'
  }

  // The next period, with the price that applies to it: a plan change waiting for the end of
  // the period starts here, and its periods are counted from here.
  const pendingPrice = idOf(subscription.pendingChange?.price)
  const price: Price = await readPrice(payload, pendingPrice ?? subscription.price)
  const quantity = (pendingPrice !== null ? subscription.pendingChange?.quantity : null) ?? subscription.quantity
  const anchor = pendingPrice !== null ? currentEnd : new Date(subscription.billingAnchor ?? subscription.currentPeriodStart!)
  const nextNumber = pendingPrice !== null ? 1 : periodNumber + 1
  const nextEnd = periodEnd(anchor, price, nextNumber, runtime.timeZone)

  // The claim: of two runs that read the same subscription, one moves the counter and the
  // period, and the other finds the counter moved and stops. It is committed before the
  // provider is asked to charge.
  const claimed = await claimUpdate(payload, {
    id: subscription.id,
    collection: runtime.subscriptions,
    onlyIf: { renewalSequence: sequence },
    set: {
      currentPeriodEnd: nextEnd,
      currentPeriodStart: currentEnd,
      periodNumber: nextNumber,
      renewalSequence: sequence + 1,
    },
  })
  if (!claimed) {
    return 'skipped'
  }
  const renewed: Subscription = {
    ...subscription,
    currentPeriodEnd: nextEnd.toISOString(),
    currentPeriodStart: currentEnd.toISOString(),
    periodNumber: nextNumber,
    renewalSequence: sequence + 1,
  }
  if (pendingPrice !== null) {
    await payload.update({
      id: subscription.id,
      collection: runtime.subscriptions,
      context: asPlugin(),
      data: { billingAnchor: anchor.toISOString(), pendingChange: { price: null, quantity: null }, price: price.id, quantity } as never,
      overrideAccess: true,
    })
    renewed.price = price.id
    renewed.quantity = quantity
  }

  const mandate = subscription.providerIds?.mandateId
  try {
    const { invoice, payment } = await chargePeriod(payload, {
      mode: mandate ? 'renewal' : 'first',
      period: { end: nextEnd, start: currentEnd },
      price,
      quantity,
      subscription: renewed,
    })
    if (payment.status === 'pending') {
      // Waiting: for the customer (no saved payment method, or the bank asks them to confirm),
      // or for a direct debit to clear. The period runs; a failure moves the subscription to
      // past_due, a success clears this.
      const latest = await payload.findByID({ id: subscription.id, collection: runtime.subscriptions, depth: 0, overrideAccess: true })
      await payload.update({
        id: subscription.id,
        collection: runtime.subscriptions,
        context: asPlugin(),
        data: {
          dunning: { ...(latest.dunning as object), invoice: invoice.id, lastFailure: mandate ? null : 'No saved payment method' },
          ...(mandate ? {} : { status: 'past_due' }),
        } as never,
        overrideAccess: true,
      })
    }
  } catch (error) {
    // Nothing could be charged: the period has begun without a payment.
    await payload.update({
      id: subscription.id,
      collection: runtime.subscriptions,
      context: asPlugin(),
      data: { dunning: { lastFailure: error instanceof Error ? error.message : String(error) }, status: 'past_due' } as never,
      overrideAccess: true,
    })
    throw error
  }
  return 'renewed'
}
