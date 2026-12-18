import type { Payload, PayloadRequest } from 'payload'

import type { Price, Ref } from '../types.js'

import { SubscriptionError } from '../errors.js'
import { runtimeOf } from '../runtime.js'
import { idOf } from '../types.js'

export const readPrice = async (payload: Payload, id: Ref, req?: PayloadRequest): Promise<Price> => {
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
