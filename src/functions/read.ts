import type { Payload, PayloadRequest } from 'payload'

import type { Price, Ref, Subscription } from '../types.js'

import { SubscriptionError } from '../errors.js'
import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'

/**
 * Whether `id` can be the id of a document on this database. MongoDB refuses a query for an
 * id that is not an ObjectId, where SQL databases find nothing.
 */
const possibleId = (payload: Payload, id: unknown): boolean =>
  payload.db.name !== 'mongoose' || /^[a-f0-9]{24}$/i.test(String(id))

export const readPrice = async (payload: Payload, id: Ref, req?: PayloadRequest): Promise<Price> => {
  if (!possibleId(payload, idOf(id))) {
    throw new SubscriptionError('not-found', `Price ${String(idOf(id))} does not exist`)
  }
  const found = await payload.find({
    collection: runtimeOf(payload).prices,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: { id: { equals: idOf(id) } },
  })
  if (!found.docs[0]) {
    throw new SubscriptionError('not-found', `Price ${String(idOf(id))} does not exist`)
  }
  return found.docs[0] as unknown as Price
}

export const readSubscription = async (payload: Payload, id: Ref, req?: PayloadRequest): Promise<Subscription> => {
  if (!possibleId(payload, idOf(id))) {
    throw new SubscriptionError('not-found', `Subscription ${String(idOf(id))} does not exist`)
  }
  const found = await payload.find({
    collection: runtimeOf(payload).subscriptions,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where: { id: { equals: idOf(id) } },
  })
  if (!found.docs[0]) {
    throw new SubscriptionError('not-found', `Subscription ${String(idOf(id))} does not exist`)
  }
  return found.docs[0] as unknown as Subscription
}
