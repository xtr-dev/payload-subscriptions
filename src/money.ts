/** Whether `value` is a whole number from `min` that a JavaScript number holds exactly. */
export const isWhole = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min

/** `value` in upper case when it is a currency code that `Intl` knows, and otherwise `null`. */
export const currencyCode = (value: unknown): null | string => {
  if (typeof value !== 'string' || !/^[a-z]{3}$/i.test(value)) {
    return null
  }
  const code = value.toUpperCase()
  try {
    new Intl.NumberFormat('en', { currency: code, style: 'currency' })
    return code
  } catch {
    return null
  }
}
