import type { CollectionAfterChangeHook, CollectionBeforeValidateHook, CollectionConfig, Field } from 'payload'

import { changed } from '../compare.js'
import { isPluginWrite } from '../write.js'
import { refusal } from '../refusal.js'

/**
 * Adds to a billing collection (payments, invoices) the subscription a document belongs to
 * and the period it is for. Only the plugin writes them: a payment that points at a
 * subscription moves that subscription when it succeeds, so letting any other write set it
 * would let that write activate a subscription.
 */
export const addSubscriptionFields = (
  collection: CollectionConfig,
  subscriptionsSlug: string,
  afterChange?: CollectionAfterChangeHook,
  extraFields: Field[] = [],
): CollectionConfig => {
  const guard: CollectionBeforeValidateHook = ({ context, data, originalDoc }) => {
    if (data && !isPluginWrite(context)) {
      for (const name of ['subscription', 'subscriptionPeriod', ...extraFields.map((field) => ('name' in field ? field.name : ''))]) {
        if (name in data && changed(originalDoc?.[name], data[name])) {
          throw refusal(`${name} is kept by the subscriptions plugin`, name)
        }
      }
    }
    return data
  }
  const fields: Field[] = [
    {
      name: 'subscription',
      type: 'relationship',
      admin: { position: 'sidebar', readOnly: true },
      index: true,
      relationTo: subscriptionsSlug,
    },
    {
      name: 'subscriptionPeriod',
      type: 'group',
      admin: { position: 'sidebar', readOnly: true },
      fields: [
        { name: 'start', type: 'date', index: true },
        { name: 'end', type: 'date' },
      ],
    },
    ...extraFields,
  ]
  return {
    ...collection,
    fields: [...collection.fields, ...fields],
    hooks: {
      ...collection.hooks,
      afterChange: [...(collection.hooks?.afterChange ?? []), ...(afterChange ? [afterChange] : [])],
      beforeValidate: [guard, ...(collection.hooks?.beforeValidate ?? [])],
    },
  }
}

/**
 * The field of an invoice that a renewal charge created: the `renewalSequence` of the renewal
 * that claimed its period. A run that finishes the charge after a crash finds the invoice by
 * it, and tells it apart from the invoice of a plan change for the same period.
 */
export const renewalInvoiceField: Field = {
  name: 'subscriptionRenewal',
  type: 'number',
  admin: { position: 'sidebar', readOnly: true },
}
