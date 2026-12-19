import type { CollectionAfterChangeHook, CollectionBeforeValidateHook, CollectionConfig, Field } from 'payload'

import type { ResolvedConfig } from '../config.js'

import { changed } from '../compare.js'
import { isPluginWrite } from '../write.js'
import { refusal } from '../refusal.js'
import { withDefaultAccess } from './access.js'

const SUBSCRIPTION_STATUSES = ['incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'canceled'] as const

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number]

/**
 * The steps of a renewal charge, in order: `plan` applies a plan change that waits for the
 * period end, `invoice` creates the invoice, `payment` has started the payment, and
 * `unknown` means a payment was started and its outcome cannot be read from the database.
 */
export const RENEWAL_CHARGE_STEPS = ['plan', 'invoice', 'payment', 'unknown'] as const

export type RenewalChargeStep = (typeof RENEWAL_CHARGE_STEPS)[number]

/** Fields anyone with write access may change. Every other field is the plugin's. */
const HOST_FIELDS = new Set(['billingAddress', 'customerInfo', 'metadata'])

export const createSubscriptionsCollection = (config: ResolvedConfig, afterChange: CollectionAfterChangeHook): CollectionConfig => {
  const guard: CollectionBeforeValidateHook = ({ context, data, operation, originalDoc }) => {
    if (!data) {
      return data
    }
    if (!isPluginWrite(context)) {
      if (operation === 'create') {
        throw refusal('Subscriptions are created with createSubscription', 'status')
      }
      for (const [name, value] of Object.entries(data)) {
        if (!HOST_FIELDS.has(name) && fieldNames.has(name) && changed(originalDoc?.[name], value)) {
          throw refusal(`${name} is kept by the subscriptions plugin and changes only through its functions`, name)
        }
      }
    }
    if ('provider' in data && data.provider !== undefined && !config.providers.includes(String(data.provider))) {
      throw refusal(`provider must be one of billing's providers: ${config.providers.join(', ') || 'none'}`, 'provider')
    }
    return data
  }

  const fields: Field[] = [
    { name: 'price', type: 'relationship', index: true, relationTo: config.prices.slug, required: true },
    { name: 'quantity', type: 'number', defaultValue: 1, min: 1, required: true },
    { name: 'provider', type: 'text', required: true },
    {
      name: 'status',
      type: 'select',
      defaultValue: 'incomplete',
      index: true,
      options: SUBSCRIPTION_STATUSES.map((value) => ({ label: value, value })),
      required: true,
    },
    ...(config.customerCollection
      ? [{ name: 'customer', type: 'relationship', index: true, relationTo: config.customerCollection } as Field]
      : []),
    {
      name: 'customerInfo',
      type: 'group',
      admin: { description: 'Copied onto every invoice of the subscription' },
      fields: [
        { name: 'name', type: 'text' },
        { name: 'email', type: 'email' },
        { name: 'company', type: 'text' },
        { name: 'taxId', type: 'text' },
      ],
    },
    {
      name: 'billingAddress',
      type: 'group',
      fields: [
        { name: 'line1', type: 'text' },
        { name: 'line2', type: 'text' },
        { name: 'city', type: 'text' },
        { name: 'state', type: 'text' },
        { name: 'postalCode', type: 'text' },
        { name: 'country', type: 'text' },
      ],
    },
    { name: 'currentPeriodStart', type: 'date', admin: { date: { pickerAppearance: 'dayAndTime' } } },
    { name: 'currentPeriodEnd', type: 'date', admin: { date: { pickerAppearance: 'dayAndTime' } }, index: true },
    {
      name: 'billingAnchor',
      type: 'date',
      admin: { description: 'Where the periods are counted from: the start of the first paid period' },
    },
    { name: 'periodNumber', type: 'number', admin: { description: 'The current period, counted from the anchor. 0 during a trial' }, defaultValue: 0 },
    { name: 'trialEnd', type: 'date' },
    { name: 'cancelAtPeriodEnd', type: 'checkbox', defaultValue: false },
    { name: 'canceledAt', type: 'date' },
    { name: 'endedAt', type: 'date' },
    {
      name: 'pendingChange',
      type: 'group',
      admin: { description: 'A plan change that takes effect at the end of the period' },
      fields: [
        { name: 'price', type: 'relationship', relationTo: config.prices.slug },
        { name: 'quantity', type: 'number' },
      ],
    },
    {
      name: 'pendingUpgrade',
      type: 'group',
      admin: { description: 'A plan change that takes effect when its invoice is paid' },
      fields: [
        { name: 'price', type: 'relationship', relationTo: config.prices.slug },
        { name: 'quantity', type: 'number' },
        { name: 'invoice', type: 'relationship', relationTo: config.invoices },
      ],
    },
    {
      name: 'dunning',
      type: 'group',
      admin: { description: 'Retries of a failed renewal' },
      fields: [
        { name: 'attempts', type: 'number', defaultValue: 0 },
        { name: 'firstFailedAt', type: 'date' },
        { name: 'nextAttemptAt', type: 'date', index: true },
        { name: 'lastFailure', type: 'text' },
        { name: 'invoice', type: 'relationship', relationTo: config.invoices },
      ],
    },
    {
      name: 'renewalSequence',
      type: 'number',
      admin: { description: 'Raised by every renewal and plan change, so that two cannot run at once' },
      defaultValue: 0,
    },
    // The charge of a period that a renewal claimed and has not finished, so that a run after a
    // crash finishes it. Top-level plain fields, because claimUpdate tests and writes them in one
    // statement. See docs/renewals.md.
    {
      name: 'renewalCharge',
      type: 'select',
      admin: { description: 'The step of a renewal charge that has not finished. Empty when none is open' },
      index: true,
      options: RENEWAL_CHARGE_STEPS.map((value) => ({ label: value, value })),
    },
    { name: 'renewalChargeClaim', type: 'number', admin: { description: 'The renewalSequence of the renewal that started the charge' } },
    {
      name: 'renewalChargeLease',
      type: 'date',
      admin: { date: { pickerAppearance: 'dayAndTime' }, description: 'When the run that works on the charge took it over' },
    },
    { name: 'renewalChargeInvoice', type: 'text', admin: { description: 'The id of the invoice the charge pays, once a payment for it is started' } },
    { name: 'providerIds', type: 'json', admin: { description: 'The customer and mandate or payment method at the provider' } },
    { name: 'metadata', type: 'json' },
  ]
  const fieldNames = new Set(fields.map((field) => ('name' in field ? field.name : '')))

  return {
    slug: config.subscriptions.slug,
    access: withDefaultAccess(config.subscriptions.access),
    admin: { defaultColumns: ['id', 'status', 'price', 'currentPeriodEnd'], group: 'Billing' },
    fields: fields.map((field) => ('name' in field && !HOST_FIELDS.has(field.name) ? { ...field, admin: { ...field.admin, readOnly: true } } as Field : field)),
    hooks: { afterChange: [afterChange], beforeValidate: [guard] },
  }
}
