import { APIError } from 'payload'

/** A 400 answer that names the field at fault, so the admin panel marks it. */
export const refusal = (message: string, path?: string): APIError =>
  new APIError(message, 400, path ? { errors: [{ message, path }] } : null, true)
