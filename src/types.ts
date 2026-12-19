import type { RenewalChargeStep, SubscriptionStatus } from './collections/subscriptions.js'

/** A relationship as Payload returns it: an id, or the document at depth 1 or more. */
export type Ref = number | string | { id: number | string }

export const idOf = (ref: null | Ref | undefined): null | number | string =>
  ref === null || ref === undefined ? null : typeof ref === 'object' ? ref.id : ref

/** A price document as the plugin reads it. */
export interface Price {
  active?: boolean | null
  amount: number
  currency: string
  id: number | string
  interval: 'day' | 'month' | 'week' | 'year'
  intervalCount: number
  name: string
  pricesIncludeTax?: boolean | null
  taxCategory?: null | string
  taxRate?: null | number
  trialDays?: null | number
}

/** A subscription document as the plugin reads it. */
export interface Subscription {
  billingAddress?: null | Record<string, unknown>
  billingAnchor?: null | string
  cancelAtPeriodEnd?: boolean | null
  canceledAt?: null | string
  currentPeriodEnd?: null | string
  currentPeriodStart?: null | string
  customer?: null | Ref
  customerInfo?: null | Record<string, unknown>
  dunning?: { attempts?: null | number; firstFailedAt?: null | string; invoice?: null | Ref; lastFailure?: null | string; nextAttemptAt?: null | string } | null
  endedAt?: null | string
  id: number | string
  metadata?: unknown
  pendingChange?: { price?: null | Ref; quantity?: null | number } | null
  pendingUpgrade?: { invoice?: null | Ref; price?: null | Ref; quantity?: null | number } | null
  periodNumber?: null | number
  price: Ref
  provider: string
  providerIds?: null | { customerId?: null | string; mandateId?: null | string }
  quantity: number
  renewalCharge?: null | RenewalChargeStep
  renewalChargeClaim?: null | number
  renewalChargeInvoice?: null | string
  renewalChargeLease?: null | string
  renewalSequence?: null | number
  status: SubscriptionStatus
  trialEnd?: null | string
}

/** The fields of a billing payment the plugin reads. */
export interface BillingPayment {
  amount: number
  checkoutUrl?: null | string
  id: number | string
  invoice?: null | Ref
  recurring?: { customerId?: null | string; mandateId?: null | string; mode?: 'first' | 'renewal' | null } | null
  status: string
  subscription?: null | Ref
  subscriptionPeriod?: { end?: null | string; start?: null | string } | null
}
