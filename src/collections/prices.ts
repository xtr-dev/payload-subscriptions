import type { CollectionBeforeValidateHook, CollectionConfig, Field } from 'payload'

import type { ResolvedConfig } from '../config.js'

import { changed } from '../compare.js'
import { currencyCode, isWhole } from '../money.js'
import { refusal } from '../refusal.js'
import { withDefaultAccess } from './access.js'

/** What a subscription pays: these fields of a price cannot change once a subscription uses it. */
const PAID_TERMS = ['amount', 'currency', 'interval', 'intervalCount', 'pricesIncludeTax', 'taxCategory', 'taxRate'] as const

const INTERVALS = ['day', 'week', 'month', 'year'] as const

export const createPricesCollection = (config: ResolvedConfig): CollectionConfig => {
  const validate: CollectionBeforeValidateHook = async ({ data, operation, originalDoc, req }) => {
    if (!data) {
      return data
    }
    const sent = (name: string) => operation === 'create' || name in data
    if (sent('amount') && !isWhole(data.amount, 0)) {
      throw refusal('amount must be a whole number of minor units from 0', 'amount')
    }
    if (sent('currency')) {
      const code = currencyCode(data.currency)
      if (!code) {
        throw refusal('currency must be an ISO 4217 code such as EUR', 'currency')
      }
      data.currency = code
    }
    if (sent('intervalCount') && data.intervalCount !== undefined && !isWhole(data.intervalCount, 1)) {
      throw refusal('intervalCount must be a whole number from 1', 'intervalCount')
    }
    if ('trialDays' in data && data.trialDays !== null && data.trialDays !== undefined && !isWhole(data.trialDays, 0)) {
      throw refusal('trialDays must be a whole number from 0', 'trialDays')
    }

    if (operation === 'update' && originalDoc) {
      const touched = PAID_TERMS.filter((name) => name in data && changed(originalDoc[name], data[name]))
      if (touched.length > 0) {
        const inUse = await req.payload.count({
          collection: config.subscriptions.slug,
          overrideAccess: true,
          req,
          where: { or: [{ price: { equals: originalDoc.id } }, { 'pendingChange.price': { equals: originalDoc.id } }] },
        })
        if (inUse.totalDocs > 0) {
          throw refusal(
            `${touched[0]} cannot change: a subscription uses this price. Create a new price instead`,
            touched[0],
          )
        }
      }
    }
    return data
  }

  const fields: Field[] = [
    { name: 'name', type: 'text', admin: { description: 'Shown on invoices, for example "Studio plan, monthly"' }, required: true },
    ...(config.productCollection
      ? [{ name: 'product', type: 'relationship', index: true, relationTo: config.productCollection } as Field]
      : []),
    { name: 'amount', type: 'number', admin: { description: 'For one period, in the smallest unit of the currency' }, required: true },
    { name: 'currency', type: 'text', required: true },
    {
      name: 'interval',
      type: 'select',
      options: INTERVALS.map((value) => ({ label: value, value })),
      required: true,
    },
    { name: 'intervalCount', type: 'number', admin: { description: 'A quarterly price is a month with 3' }, defaultValue: 1, required: true },
    { name: 'trialDays', type: 'number' },
    { name: 'taxRate', type: 'number', admin: { description: 'Percent, as on billing invoice lines' } },
    { name: 'taxCategory', type: 'text' },
    { name: 'pricesIncludeTax', type: 'checkbox', defaultValue: false },
    { name: 'active', type: 'checkbox', admin: { description: 'An inactive price takes no new subscriptions' }, defaultValue: true },
  ]

  return {
    slug: config.prices.slug,
    access: withDefaultAccess(config.prices.access),
    admin: { defaultColumns: ['name', 'amount', 'currency', 'interval', 'active'], group: 'Billing', useAsTitle: 'name' },
    fields,
    hooks: { beforeValidate: [validate] },
  }
}
