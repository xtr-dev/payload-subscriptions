import type { Payload, PayloadRequest } from 'payload'

import type { BillingPayment, Price, Subscription } from '../types.js'

import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'
import { asPlugin } from '../write.js'

/** "1 Jan 2027 to 31 Jan 2027": the last day shown is the one before the end. */
const describePeriod = (start: Date, end: Date, timeZone: string): string => {
  const format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone, year: 'numeric' })
  return `${format.format(start)} to ${format.format(new Date(end.getTime() - 1))}`
}

const testRenewalOutcome = (subscription: Subscription): unknown => {
  const metadata = subscription.metadata
  return typeof metadata === 'object' && metadata !== null ? (metadata as Record<string, unknown>).testRenewalOutcome : undefined
}

export interface PaymentArgs {
  invoice: { amount: number; id: number | string; number?: unknown }
  mode: 'first' | 'renewal'
  period: { end: Date; start: Date }
  price: Pick<Price, 'currency' | 'name'>
  redirectUrl?: string
  req?: PayloadRequest
  subscription: Subscription
}

/**
 * A payment of an invoice of a subscription: a first payment that saves the payment method,
 * or a renewal that charges the saved one. Also used for the retries of a failed renewal,
 * which pay the same invoice.
 */
export const createPeriodPayment = async (payload: Payload, args: PaymentArgs): Promise<BillingPayment> => {
  const runtime = runtimeOf(payload)
  const { invoice, period, price, req, subscription } = args
  return (await payload.create({
    collection: runtime.payments,
    context: asPlugin(),
    data: {
      amount: invoice.amount,
      currency: price.currency,
      description: `${String(invoice.number ?? 'Invoice')}: ${price.name}`,
      invoice: invoice.id,
      // The test provider takes the outcome of a renewal from the payment's metadata; a
      // subscription of the test provider can ask for one in its own metadata.
      ...(subscription.provider === 'test' && testRenewalOutcome(subscription) ? { metadata: { testRenewalOutcome: testRenewalOutcome(subscription) } } : {}),
      provider: subscription.provider,
      recurring:
        args.mode === 'first'
          ? { customerId: subscription.providerIds?.customerId ?? undefined, mode: 'first' }
          : { customerId: subscription.providerIds?.customerId ?? undefined, mandateId: subscription.providerIds?.mandateId ?? undefined, mode: 'renewal' },
      redirectUrl: args.redirectUrl,
      status: 'pending',
      subscription: subscription.id,
      subscriptionPeriod: { end: period.end.toISOString(), start: period.start.toISOString() },
    } as never,
    overrideAccess: true,
    req,
  })) as unknown as BillingPayment
}

export interface ChargeArgs {
  /** Lines in place of the price's one line, for a plan change. */
  items?: Record<string, unknown>[]
  mode: 'first' | 'renewal'
  period: { end: Date; start: Date }
  price: Price
  quantity: number
  redirectUrl?: string
  req?: PayloadRequest
  subscription: Subscription
}

export interface Charge {
  invoice: Record<string, unknown> & { amount: number; id: number | string }
  payment: BillingPayment
}

/**
 * Creates the open invoice for a period of a subscription, with billing's numbering and tax.
 * `renewal` is the `renewalSequence` of the renewal the invoice is for, stored as the
 * invoice's `subscriptionRenewal`.
 */
export const createPeriodInvoice = async (payload: Payload, args: ChargeArgs & { renewal?: number }): Promise<Charge['invoice']> => {
  const runtime = runtimeOf(payload)
  const { period, price, quantity, req, subscription } = args
  const items = args.items ?? [
    {
      description: `${price.name}, ${describePeriod(period.start, period.end, runtime.timeZone)}`,
      quantity,
      unitAmount: price.amount,
      ...(typeof price.taxRate === 'number' ? { taxRate: price.taxRate } : {}),
      ...(price.taxCategory ? { taxCategory: price.taxCategory } : {}),
    },
  ]
  const customer = idOf(subscription.customer)
  return (await payload.create({
    collection: runtime.invoices,
    context: asPlugin(),
    data: {
      billingAddress: subscription.billingAddress ?? undefined,
      currency: price.currency,
      ...(customer !== null ? { customer } : {}),
      customerInfo: subscription.customerInfo ?? undefined,
      items,
      pricesIncludeTax: price.pricesIncludeTax === true,
      status: 'open',
      subscription: subscription.id,
      ...(args.renewal !== undefined ? { subscriptionRenewal: args.renewal } : {}),
      subscriptionPeriod: { end: period.end.toISOString(), start: period.start.toISOString() },
    } as never,
    overrideAccess: true,
    req,
  })) as unknown as Charge['invoice']
}

/**
 * Creates the invoice for a period of a subscription and a payment for it at the
 * subscription's provider: a first payment that saves the payment method, or a renewal that
 * charges the saved one. When the payment cannot be created, the invoice is voided, so its
 * number stays in the series and nothing is left open.
 */
export const chargePeriod = async (payload: Payload, args: ChargeArgs): Promise<Charge> => {
  const runtime = runtimeOf(payload)
  const { period, price, req, subscription } = args
  const invoice = await createPeriodInvoice(payload, args)
  try {
    const payment = await createPeriodPayment(payload, { invoice, mode: args.mode, period, price, redirectUrl: args.redirectUrl, req, subscription })
    return { invoice, payment }
  } catch (error) {
    await payload.update({ id: invoice.id, collection: runtime.invoices, context: asPlugin(), data: { status: 'void' } as never, overrideAccess: true, req })
    throw error
  }
}
