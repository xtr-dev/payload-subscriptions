/** Why a function of the plugin refused. `code` is for code, `message` for people. */
export class SubscriptionError extends Error {
  readonly code:
    | 'change-in-progress'
    | 'no-payment-method'
    | 'not-found'
    | 'price-inactive'
    | 'price-mismatch'
    | 'renewal-in-progress'
    | 'wrong-status'

  constructor(code: SubscriptionError['code'], message: string) {
    super(message)
    this.name = 'SubscriptionError'
    this.code = code
  }
}
