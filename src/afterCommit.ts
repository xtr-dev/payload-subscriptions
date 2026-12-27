import type { Payload, PayloadRequest } from 'payload'

import { deferUntilCommitted } from '@xtr-dev/payload-tx'

/**
 * Runs a host hook once the write that caused it is committed, or at once without a
 * transaction. An error in the hook is logged: the change it reports has happened.
 *
 * `run` gets the request to hand to the host: after a commit, a copy of `req` outside the
 * committed transaction, so the host's own writes with it start fresh; without a transaction,
 * `req` itself; and `undefined` when the plugin's write had no request (a renewal run).
 */
export const afterCommit = async (
  payload: Payload,
  req: PayloadRequest | undefined,
  name: string,
  run: (req: PayloadRequest | undefined) => Promise<void> | void,
): Promise<void> => {
  const guarded = async (hostReq: PayloadRequest | undefined) => {
    try {
      await run(hostReq)
    } catch (error) {
      payload.logger.error(`[subscriptions] The ${name} hook threw: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const deferral = await deferUntilCommitted(payload, req, async (outside) => {
    await guarded(outside)
  })
  if (deferral.status === 'no-transaction') {
    await guarded(req)
  }
}
