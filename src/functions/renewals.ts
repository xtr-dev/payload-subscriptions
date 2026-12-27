import type { Payload } from 'payload'

import { claimUpdate } from '@xtr-dev/payload-tx'

import type { BillingPayment, Price, Subscription } from '../types.js'

import { RENEWAL_CHARGE_STEPS } from '../collections/subscriptions.js'
import { periodEnd } from '../period.js'
import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'
import { asPlugin } from '../write.js'
import { recordFailure } from '../dunning.js'
import type { Charge } from './charge.js'

import { createPeriodInvoice, createPeriodPayment } from './charge.js'
import { reportStatusChange } from '../events.js'
import { reportPlanChange } from './manage.js'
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
  /** Subscriptions for which a renewal was charged (whatever its outcome), including charges a stopped run left unfinished. */
  renewed: Array<Subscription['id']>
  /** Past due subscriptions whose open invoice was charged again (whatever its outcome). */
  retried: Array<Subscription['id']>
  /** Subscriptions another run renewed first. */
  skipped: Array<Subscription['id']>
}

type Outcome = 'ended' | 'renewed' | 'retried' | 'skipped'

/**
 * Renews every subscription whose period has ended: `active` and `trialing` ones with a
 * `currentPeriodEnd` at or before `now`. One period per subscription per run; a subscription
 * that missed several periods is renewed by the following runs, one period each.
 *
 * It also retries the past due subscriptions whose next attempt is due, see `docs/dunning.md`.
 *
 * Safe to run on several servers at once: each subscription is claimed with one atomic update
 * of its `renewalSequence` before anything is charged, and a run that loses the claim skips it.
 *
 * The claim also opens the period's charge (`renewalCharge`). A charge that its run did not
 * finish within 10 minutes, because the process stopped, is finished by a later run, whether
 * or not the period has ended. A charge whose payment was started and is not stored waits as
 * `renewalCharge: 'unknown'` and is listed in `failed` on every run until the host marks its
 * invoice paid or voids it. See `docs/renewals.md`.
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
  const retries = await payload.find({
    collection: runtime.subscriptions,
    depth: 0,
    limit: options.limit ?? 100,
    overrideAccess: true,
    pagination: false,
    sort: 'dunning.nextAttemptAt',
    where: { and: [{ status: { equals: 'past_due' } }, { 'dunning.nextAttemptAt': { less_than_equal: now.toISOString() } }] },
  })
  // Renewal charges that a run started and did not finish within its lease: the run stopped
  // between the claim and the payment, see `recover`.
  const unfinished = await payload.find({
    collection: runtime.subscriptions,
    depth: 0,
    limit: options.limit ?? 100,
    overrideAccess: true,
    pagination: false,
    sort: 'renewalChargeLease',
    where: {
      and: [
        { renewalCharge: { in: [...RENEWAL_CHARGE_STEPS] } },
        { renewalChargeLease: { less_than_equal: new Date(now.getTime() - RENEWAL_CHARGE_LEASE_MS).toISOString() } },
      ],
    },
  })
  const result: RunRenewalsResult = { ended: [], failed: [], renewed: [], retried: [], skipped: [] }
  const seen = new Set<string>()
  for (const doc of retries.docs) {
    const subscription = doc as unknown as Subscription
    try {
      result[await retry(payload, subscription, now)].push(subscription.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      payload.logger.error(`[subscriptions] Retry of subscription ${String(subscription.id)} failed: ${message}`)
      result.failed.push({ error: message, subscriptionId: subscription.id })
    }
  }
  for (const doc of [...unfinished.docs, ...due.docs]) {
    const subscription = doc as unknown as Subscription
    if (seen.has(String(subscription.id))) {
      continue
    }
    seen.add(String(subscription.id))
    try {
      const outcome: Outcome = await renew(payload, subscription, now)
      result[outcome].push(subscription.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      payload.logger.error(`[subscriptions] Renewal of subscription ${String(subscription.id)} failed: ${message}`)
      result.failed.push({ error: message, subscriptionId: subscription.id })
    }
  }
  return result
}

/**
 * How long a renewal charge belongs to the run that works on it. After that, a run takes the
 * charge over and finishes it: the run that held it is taken to have stopped.
 */
const RENEWAL_CHARGE_LEASE_MS = 10 * 60 * 1000

/** The fields of a subscription that hold no open renewal charge. */
const NO_CHARGE = { renewalCharge: null, renewalChargeClaim: null, renewalChargeInvoice: null, renewalChargeLease: null }

/** The run that holds a renewal charge: the claim it belongs to, and the lease the run holds. */
interface Holder {
  claim: number
  lease: Date
}

const renew = async (payload: Payload, subscription: Subscription, now: Date): Promise<Outcome> => {
  if (subscription.renewalCharge) {
    return recover(payload, subscription, now)
  }
  const runtime = runtimeOf(payload)
  const sequence = subscription.renewalSequence ?? 0
  const periodNumber = subscription.periodNumber ?? 0
  const currentEnd = new Date(subscription.currentPeriodEnd!)

  if (subscription.cancelAtPeriodEnd) {
    const claimed = await claimUpdate(payload, {
      id: subscription.id,
      collection: runtime.subscriptions,
      onlyIf: { renewalCharge: null, renewalSequence: sequence },
      set: { endedAt: currentEnd, renewalSequence: sequence + 1, status: 'canceled' },
    })
    if (!claimed) {
      return 'skipped'
    }
    // The claim writes to the database directly and runs no collection hooks, so the status
    // change is reported here. Only the run that won the claim gets this far: once per change.
    const ended = (await payload.findByID({ id: subscription.id, collection: runtime.subscriptions, depth: 0, overrideAccess: true })) as unknown as Subscription
    await reportStatusChange(payload, ended, subscription.status)
    return 'ended'
  }

  // The next period, with the price that applies to it: a plan change waiting for the end of
  // the period starts here, and its periods are counted from here.
  const pendingPrice = idOf(subscription.pendingChange?.price)
  const price: Price = await readPrice(payload, pendingPrice ?? subscription.price)
  const anchor = pendingPrice !== null ? currentEnd : new Date(subscription.billingAnchor ?? subscription.currentPeriodStart!)
  const nextNumber = pendingPrice !== null ? 1 : periodNumber + 1
  const nextEnd = periodEnd(anchor, price, nextNumber, runtime.timeZone)

  // The claim: of two runs that read the same subscription, one moves the counter and the
  // period, and the other finds the counter moved and stops. In the same statement the claim
  // opens the period's charge, so a run after a crash finds a period that was claimed and not
  // charged, and finishes it (see `recover`).
  const holder: Holder = { claim: sequence + 1, lease: now }
  const claimed = await claimUpdate(payload, {
    id: subscription.id,
    collection: runtime.subscriptions,
    onlyIf: { renewalCharge: null, renewalSequence: sequence },
    set: {
      currentPeriodEnd: nextEnd,
      currentPeriodStart: currentEnd,
      periodNumber: nextNumber,
      renewalCharge: pendingPrice !== null ? 'plan' : 'invoice',
      renewalChargeClaim: holder.claim,
      renewalChargeInvoice: null,
      renewalChargeLease: holder.lease,
      renewalSequence: sequence + 1,
    },
  })
  if (!claimed) {
    return 'skipped'
  }
  return charge(payload, subscription.id, holder)
}

/**
 * Takes over a renewal charge that its run did not finish, once its lease has run out, and
 * finishes it. Of several runs that try at once, one gets it.
 */
const recover = async (payload: Payload, subscription: Subscription, now: Date): Promise<Outcome> => {
  const lease = subscription.renewalChargeLease ? new Date(subscription.renewalChargeLease) : null
  const claim = subscription.renewalChargeClaim
  if (!lease || typeof claim !== 'number' || now.getTime() - lease.getTime() < RENEWAL_CHARGE_LEASE_MS) {
    return 'skipped'
  }
  const taken = await claimUpdate(payload, {
    id: subscription.id,
    collection: runtimeOf(payload).subscriptions,
    onlyIf: { renewalChargeClaim: claim, renewalChargeLease: lease },
    set: { renewalChargeLease: now },
  })
  if (!taken) {
    return 'skipped'
  }
  payload.logger.warn(`[subscriptions] Finishing the renewal charge of subscription ${String(subscription.id)} (step ${subscription.renewalCharge}), which an earlier run started`)
  return charge(payload, subscription.id, { claim, lease: now })
}

/** Whether the run of `holder` still holds the subscription's renewal charge. */
const holds = (subscription: Subscription, holder: Holder) =>
  subscription.renewalChargeClaim === holder.claim &&
  Boolean(subscription.renewalChargeLease) &&
  new Date(subscription.renewalChargeLease!).getTime() === holder.lease.getTime()

type Invoice = Charge['invoice'] & { status?: string }

/**
 * Takes a renewal charge from the step it is at to the end: the plan change, the invoice,
 * one payment, and what the payment's outcome means for the subscription. Each step is
 * written before the next begins, so a run that takes the charge over continues where the
 * last one stopped. The step from `invoice` to `payment` is a claim, so a payment is
 * started at most once per invoice.
 *
 * Every write first checks that `holder` still holds the charge. A run that lost it, because
 * it was paused past its lease and another run took over, stops with `skipped`.
 */
const charge = async (payload: Payload, id: Subscription['id'], holder: Holder): Promise<Outcome> => {
  const runtime = runtimeOf(payload)
  const read = async () => (await payload.findByID({ id, collection: runtime.subscriptions, depth: 0, overrideAccess: true })) as unknown as Subscription
  const fenced = { renewalChargeClaim: holder.claim, renewalChargeLease: holder.lease }
  const findInvoice = async (invoiceId: number | string) =>
    (await payload.find({ collection: runtime.invoices, depth: 0, limit: 1, overrideAccess: true, pagination: false, where: { id: { equals: invoiceId } } }))
      .docs[0] as unknown as Invoice | undefined

  for (;;) {
    const subscription = await read()
    if (!holds(subscription, holder)) {
      return 'skipped'
    }
    const period = { end: new Date(subscription.currentPeriodEnd!), start: new Date(subscription.currentPeriodStart!) }

    if (subscription.renewalCharge === 'plan') {
      const previous = { price: subscription.price, quantity: subscription.quantity }
      const pendingPrice = idOf(subscription.pendingChange?.price)
      const updated = (await payload.update({
        id,
        collection: runtime.subscriptions,
        context: asPlugin(),
        data: {
          billingAnchor: period.start.toISOString(),
          pendingChange: { price: null, quantity: null },
          price: pendingPrice ?? idOf(subscription.price),
          quantity: subscription.pendingChange?.quantity ?? subscription.quantity,
          renewalCharge: 'invoice',
        } as never,
        overrideAccess: true,
      })) as unknown as Subscription
      if (pendingPrice !== null) {
        await reportPlanChange(payload, updated, previous)
      }
      continue
    }

    if (subscription.renewalCharge === 'invoice') {
      if (subscription.status === 'canceled') {
        // Ended at once while the charge was open: the period it claimed is not charged.
        await claimUpdate(payload, { id, collection: runtime.subscriptions, onlyIf: { ...fenced, renewalCharge: 'invoice' }, set: NO_CHARGE })
        return 'skipped'
      }
      const price = await readPrice(payload, subscription.price)
      const mode = subscription.providerIds?.mandateId ? 'renewal' : 'first'
      let invoice: Invoice
      try {
        // An invoice a run created for this claim before it stopped is used again.
        const earlier = (
          await payload.find({
            collection: runtime.invoices,
            depth: 0,
            limit: 1,
            overrideAccess: true,
            sort: 'createdAt',
            where: { and: [{ subscription: { equals: id } }, { subscriptionRenewal: { equals: holder.claim } }, { status: { equals: 'open' } }] },
          })
        ).docs[0] as unknown as Invoice | undefined
        invoice = earlier ?? (await createPeriodInvoice(payload, { mode, period, price, quantity: subscription.quantity, renewal: holder.claim, subscription }))
      } catch (error) {
        await fail(payload, id, holder, error, null)
        throw error
      }
      const started = await claimUpdate(payload, {
        id,
        collection: runtime.subscriptions,
        onlyIf: { ...fenced, renewalCharge: 'invoice' },
        set: { renewalCharge: 'payment', renewalChargeInvoice: String(invoice.id) },
      })
      if (!started) {
        return 'skipped'
      }
      let payment: BillingPayment
      try {
        payment = await createPeriodPayment(payload, { invoice, mode, period, price, subscription })
      } catch (error) {
        // Billing threw before or after the provider call; which one cannot be told here. The
        // period is treated as unpaid and its invoice is voided, so no retry charges it again.
        await fail(payload, id, holder, error, invoice.id)
        throw error
      }
      return finish(payload, id, holder, invoice.id, payment)
    }

    const invoiceId = subscription.renewalChargeInvoice
    const invoice = invoiceId ? await findInvoice(invoiceId) : undefined
    const payment = invoice
      ? ((
          await payload.find({ collection: runtime.payments, depth: 0, limit: 1, overrideAccess: true, sort: '-createdAt', where: { invoice: { equals: invoice.id } } })
        ).docs[0] as unknown as BillingPayment | undefined)
      : undefined
    if (payment) {
      return finish(payload, id, holder, invoice!.id, payment)
    }
    if (invoice?.status === 'paid') {
      // Marked paid by the host, who found the payment at the provider.
      await claimUpdate(payload, { id, collection: runtime.subscriptions, onlyIf: fenced, set: NO_CHARGE })
      return 'renewed'
    }
    if (subscription.renewalCharge === 'unknown' && (!invoice || invoice.status === 'void')) {
      // Voided by the host, who found no payment at the provider: charged on a new invoice.
      const again = await claimUpdate(payload, {
        id,
        collection: runtime.subscriptions,
        onlyIf: { ...fenced, renewalCharge: 'unknown' },
        set: { renewalCharge: 'invoice', renewalChargeInvoice: null },
      })
      if (!again) {
        return 'skipped'
      }
      continue
    }
    if (subscription.renewalCharge === 'payment') {
      // The payment was started and its document was never stored: it may exist at the
      // provider. Starting another one could charge the customer twice, so the charge waits
      // for the host.
      await claimUpdate(payload, { id, collection: runtime.subscriptions, onlyIf: { ...fenced, renewalCharge: 'payment' }, set: { renewalCharge: 'unknown' } })
    }
    throw new Error(
      `The payment of invoice ${String(invoiceId)} was started and is not stored; it may exist at the provider. Mark the invoice paid if the provider has the payment, or void it to charge again`,
    )
  }
}

/**
 * Applies the outcome of the charge's payment to the subscription and closes the charge, in
 * one update. A payment that succeeded or failed has done that through billing's hooks
 * already; a pending one waits for the customer or the bank.
 */
const finish = async (payload: Payload, id: Subscription['id'], holder: Holder, invoiceId: number | string, created: BillingPayment): Promise<Outcome> => {
  const runtime = runtimeOf(payload)
  const subscription = (await payload.findByID({ id, collection: runtime.subscriptions, depth: 0, overrideAccess: true })) as unknown as Subscription
  if (!holds(subscription, holder)) {
    return 'skipped'
  }
  const payment = (await payload.findByID({ id: created.id, collection: runtime.payments, depth: 0, overrideAccess: true })) as unknown as BillingPayment
  const recorded = String(idOf(subscription.dunning?.invoice)) === String(invoiceId)
  if (payment.status === 'pending' && !recorded) {
    if (payment.recurring?.mode === 'renewal') {
      // Waiting for a direct debit to clear, or for the customer to confirm with their bank.
      // The period runs; a failure moves the subscription to past_due, a success clears this.
      await payload.update({
        id: subscription.id,
        collection: runtime.subscriptions,
        context: asPlugin(),
        data: { ...NO_CHARGE, dunning: { ...subscription.dunning, invoice: invoiceId } } as never,
        overrideAccess: true,
      })
      return 'renewed'
    }
    // No saved payment method (the end of a trial): the customer has to pay through the
    // payment's checkout page. Counted as a failure, so the retry schedule reminds them and
    // ends the subscription's charges when they do not.
    const at = new Date(subscription.currentPeriodStart!)
    await recordFailure(payload, subscription, { at, invoice: invoiceId, payment, reason: 'No saved payment method' }, undefined, NO_CHARGE)
    return 'renewed'
  }
  await payload.update({ id: subscription.id, collection: runtime.subscriptions, context: asPlugin(), data: NO_CHARGE as never, overrideAccess: true })
  return 'renewed'
}

/** Nothing could be charged: the period has begun without a payment, and the charge closes. */
const fail = async (payload: Payload, id: Subscription['id'], holder: Holder, error: unknown, invoiceId: null | number | string): Promise<void> => {
  const runtime = runtimeOf(payload)
  const latest = (await payload.findByID({ id, collection: runtime.subscriptions, depth: 0, overrideAccess: true })) as unknown as Subscription
  if (!holds(latest, holder)) {
    return
  }
  const reason = error instanceof Error ? error.message : String(error)
  await recordFailure(payload, latest, { at: new Date(latest.currentPeriodStart!), invoice: null, payment: null, reason }, undefined, NO_CHARGE)
  if (invoiceId !== null) {
    await payload.update({ id: invoiceId, collection: runtime.invoices, context: asPlugin(), data: { status: 'void' } as never, overrideAccess: true })
  }
}

/**
 * Charges the open invoice of a past due subscription again. Without a saved payment method
 * there is nothing to charge: the attempt counts as failed, and the host is reminded with the
 * pending payment's checkout URL.
 */
const retry = async (payload: Payload, subscription: Subscription, now: Date): Promise<Outcome> => {
  const runtime = runtimeOf(payload)
  const sequence = subscription.renewalSequence ?? 0
  const claimed = await claimUpdate(payload, {
    id: subscription.id,
    collection: runtime.subscriptions,
    onlyIf: { renewalCharge: null, renewalSequence: sequence, status: 'past_due' },
    set: { renewalSequence: sequence + 1 },
  })
  if (!claimed) {
    return 'skipped'
  }
  const current: Subscription = { ...subscription, renewalSequence: sequence + 1 }
  const invoiceId = idOf(subscription.dunning?.invoice)
  const invoice = invoiceId === null
    ? null
    : ((await payload.findByID({ id: invoiceId, collection: runtime.invoices, depth: 0, overrideAccess: true })) as unknown as {
        amount: number
        id: number | string
        number?: unknown
        status: string
        subscriptionPeriod?: { end?: string; start?: string }
      })
  const mandate = subscription.providerIds?.mandateId
  if (!invoice || !mandate || invoice.status === 'paid') {
    const pending = invoice
      ? ((
          await payload.find({
            collection: runtime.payments,
            depth: 0,
            limit: 1,
            overrideAccess: true,
            sort: '-createdAt',
            where: { and: [{ invoice: { equals: invoice.id } }, { status: { equals: 'pending' } }] },
          })
        ).docs[0] as unknown as BillingPayment | undefined)
      : undefined
    await recordFailure(payload, current, {
      at: now,
      invoice: invoice?.id ?? null,
      payment: pending ?? null,
      reason: mandate ? 'No open invoice to charge' : 'No saved payment method',
    })
    return 'retried'
  }
  const price = await readPrice(payload, subscription.price)
  await createPeriodPayment(payload, {
    invoice,
    mode: 'renewal',
    period: {
      end: new Date(invoice.subscriptionPeriod?.end ?? subscription.currentPeriodEnd!),
      start: new Date(invoice.subscriptionPeriod?.start ?? subscription.currentPeriodStart!),
    },
    price,
    subscription: current,
  })
  return 'retried'
}
