import type { Access, CollectionConfig } from 'payload'

import { isAdminCollectionUser } from '@xtr-dev/payload-billing'

import type { CollectionAccess } from '../config.js'

const nobody: Access = () => false

/**
 * The access of a plugin collection: read for users of the admin collection, and no writes
 * through the API, as billing's collections have since 0.17. The host's own code writes
 * through the Local API, which skips access by default. What the host sets replaces a default.
 */
export const withDefaultAccess = (access: CollectionAccess): NonNullable<CollectionConfig['access']> => ({
  create: nobody,
  delete: nobody,
  read: isAdminCollectionUser,
  update: nobody,
  ...access,
})
