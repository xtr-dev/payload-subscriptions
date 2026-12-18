import type { Payload, PayloadRequest } from 'payload'

import { deferUntilCommitted } from '@xtr-dev/payload-tx'

/**
 * Runs a host hook once the write that caused it is committed, or at once without a
 * transaction. An error in the hook is logged: the change it reports has happened.
 */
export const afterCommit = async (payload: Payload, req: PayloadRequest | undefined, name: string, run: () => Promise<void> | void): Promise<void> => {
  const guarded = async () => {
    try {
      await run()
    } catch (error) {
      payload.logger.error(`[subscriptions] The ${name} hook threw: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const deferral = await deferUntilCommitted(payload, req, async () => {
    await guarded()
  })
  if (deferral.status === 'no-transaction') {
    await guarded()
  }
}
