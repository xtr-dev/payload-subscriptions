/**
 * The calculation behind a plan change in the middle of a period: what the unused part of the
 * current price is worth, what the rest of the period costs at the new price, and what the
 * customer pays now. A pure function: no database, no clock unless `at` is left out.
 *
 * Amounts are whole minor units of the currency (cents, or yen for JPY), as everywhere in
 * `@xtr-dev/payload-billing`. Every multiplication and division is done with `BigInt`, so no
 * floating point arithmetic takes part and a large amount is never a unit off.
 */

/** How the unused and remaining parts are rounded to a whole minor unit. */
export type ProrationRounding = 'down' | 'halfUp' | 'up'

/** How time is measured. */
export type ProrationUnit = 'day' | 'second'

/** One of the two prices: the current one (`from`) or the new one (`to`). */
export interface ProrationPrice {
  /** The price for the whole period, in minor units. A whole number of 0 or more. */
  amount: number
  /** The price's currency. When given it must equal the call's `currency`. */
  currency?: string
  /** The name in the line descriptions, such as "Studio plan". */
  label?: string
  /** Copied onto this price's invoice line, for billing to calculate tax. */
  taxCategory?: string
  /** Copied onto this price's invoice line, for billing to calculate tax. */
  taxRate?: number
}

export interface ProrateArgs {
  /** The moment of the change. Defaults to now. */
  at?: Date | string
  /** ISO 4217 code of both prices. */
  currency: string
  from: ProrationPrice
  /** `en-GB` by default. The locale of the dates in the line descriptions. */
  locale?: string
  /** The current period. `end` is exclusive: the first moment of the next period. */
  period: { end: Date | string; start: Date | string }
  /** `halfUp` by default. Applied to the credit and the charge alike. */
  rounding?: ProrationRounding
  /**
   * `UTC` by default. With `unit: 'day'` the zone in which calendar days are counted. It also
   * decides the dates in the line descriptions.
   */
  timeZone?: string
  to: ProrationPrice
  /** `second` by default. */
  unit?: ProrationUnit
}

/** An invoice line, ready for billing's `items`. A credit has a negative `unitAmount`. */
export interface ProrationLine {
  description: string
  kind: 'charge' | 'credit'
  quantity: 1
  taxCategory?: string
  taxRate?: number
  unitAmount: number
}

export interface Proration {
  /** What the customer pays now: `charge − credit`, and 0 when that is negative. */
  amountDue: number
  at: Date
  /** The new price for the remaining time. */
  charge: number
  /** The current price for the remaining time: what the customer paid and does not use. */
  credit: number
  /** What is left of the credit after the charge: `credit − charge`, and 0 when that is negative. */
  creditLeft: number
  /** In upper case. */
  currency: string
  /** The charge line first, then the credit line. A line of 0 is left out. */
  lines: ProrationLine[]
  period: { end: Date; start: Date }
  /** The remaining time in `unit`, from `at` to the period's end. */
  remaining: number
  /** The period's length in `unit`. */
  total: number
  unit: ProrationUnit
}

/** Why {@link prorate} refused. `code` is for code, `message` for people. */
export class ProrationError extends Error {
  readonly code: 'currency-mismatch' | 'invalid-input' | 'period-ended' | 'period-not-started'

  constructor(code: ProrationError['code'], message: string) {
    super(message)
    this.name = 'ProrationError'
    this.code = code
  }
}

const invalid = (message: string) => new ProrationError('invalid-input', message)

const readAmount = (value: unknown, name: string): bigint => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalid(`${name} must be a whole number of minor units from 0 to ${Number.MAX_SAFE_INTEGER}, got ${String(value)}`)
  }
  return BigInt(value)
}

const readCurrency = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || !/^[a-z]{3}$/i.test(value)) {
    throw invalid(`${name} must be a three-letter ISO 4217 code, got ${String(value)}`)
  }
  const code = value.toUpperCase()
  try {
    new Intl.NumberFormat('en', { currency: code, style: 'currency' })
  } catch {
    throw invalid(`${name} is not a currency code, got ${String(value)}`)
  }
  return code
}

const readDate = (value: unknown, name: string): Date => {
  const date = value instanceof Date ? new Date(value.getTime()) : typeof value === 'string' ? new Date(value) : new Date(Number.NaN)
  if (Number.isNaN(date.getTime())) {
    throw invalid(`${name} must be a Date or a date string, got ${String(value)}`)
  }
  return date
}

const wholeSeconds = (date: Date): bigint => BigInt(Math.floor(date.getTime() / 1000))

/** The calendar date of `date` in `timeZone` as a day count since 1970-01-01. */
const dayNumber = (date: Date, format: Intl.DateTimeFormat): bigint => {
  const parts = Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value]))
  return BigInt(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86_400_000)
}

/** `amount × part / whole`, rounded as asked. All three are 0 or more and `whole` is above 0. */
const share = (amount: bigint, part: bigint, whole: bigint, rounding: ProrationRounding): bigint => {
  const product = amount * part
  if (rounding === 'down') {
    return product / whole
  }
  if (rounding === 'up') {
    return (product + whole - 1n) / whole
  }
  return (2n * product + whole) / (2n * whole)
}

/**
 * Calculates a plan change at `at` within `period`, from the price `from` to the price `to`.
 *
 * - By seconds (the default) the remaining time is the whole seconds from `at` to the end.
 *   Instants are compared, so offsets and time zones do not matter.
 * - By days, both are counted in calendar days in `timeZone`: the period has as many days as
 *   there are dates from its start to its end, and the day of the change counts as remaining.
 *   A day with a DST change is one day, and 29 February is one day.
 * - The credit (`from` for the remaining time) and the charge (`to` for the remaining time)
 *   are each rounded to a whole minor unit with `rounding`. Equal prices therefore always give
 *   an equal credit and charge, and nothing is due.
 *
 * Throws a {@link ProrationError}: `currency-mismatch` when a price is in another currency,
 * `period-ended` when `at` is at or after the end, `period-not-started` when `at` is before the
 * start, and `invalid-input` for anything that cannot be calculated with.
 */
export const prorate = (args: ProrateArgs): Proration => {
  const currency = readCurrency(args.currency, 'currency')
  for (const side of ['from', 'to'] as const) {
    const price = args[side] as ProrationPrice | undefined
    if (typeof price !== 'object' || price === null) {
      throw invalid(`${side} must be a price`)
    }
    if (price.currency !== undefined && readCurrency(price.currency, `${side}.currency`) !== currency) {
      throw new ProrationError('currency-mismatch', `${side} is in ${price.currency.toUpperCase()}, not in ${currency}`)
    }
  }
  const fromAmount = readAmount(args.from.amount, 'from.amount')
  const toAmount = readAmount(args.to.amount, 'to.amount')

  const unit = args.unit ?? 'second'
  if (unit !== 'second' && unit !== 'day') {
    throw invalid(`unit must be 'second' or 'day', got ${String(unit)}`)
  }
  const rounding = args.rounding ?? 'halfUp'
  if (rounding !== 'halfUp' && rounding !== 'down' && rounding !== 'up') {
    throw invalid(`rounding must be 'halfUp', 'down' or 'up', got ${String(rounding)}`)
  }
  const timeZone = args.timeZone ?? 'UTC'
  let dateParts: Intl.DateTimeFormat
  try {
    dateParts = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'numeric', timeZone, year: 'numeric' })
  } catch {
    throw invalid(`timeZone is not a time zone, got ${String(timeZone)}`)
  }

  const start = readDate(args.period?.start, 'period.start')
  const end = readDate(args.period?.end, 'period.end')
  const at = args.at === undefined ? new Date() : readDate(args.at, 'at')
  if (end.getTime() <= start.getTime()) {
    throw invalid('period.end must be after period.start')
  }
  if (at.getTime() < start.getTime()) {
    throw new ProrationError('period-not-started', `The period starts at ${start.toISOString()}, after ${at.toISOString()}`)
  }
  if (at.getTime() >= end.getTime()) {
    throw new ProrationError('period-ended', `The period ended at ${end.toISOString()}`)
  }

  const [total, remaining] =
    unit === 'second'
      ? [wholeSeconds(end) - wholeSeconds(start), wholeSeconds(end) - wholeSeconds(at)]
      : [dayNumber(end, dateParts) - dayNumber(start, dateParts), dayNumber(end, dateParts) - dayNumber(at, dateParts)]
  if (total <= 0n) {
    throw invalid(`The period is shorter than one ${unit}`)
  }

  const credit = share(fromAmount, remaining, total, rounding)
  const charge = share(toAmount, remaining, total, rounding)

  let shown: Intl.DateTimeFormat
  try {
    shown = new Intl.DateTimeFormat(args.locale ?? 'en-GB', { day: 'numeric', month: 'short', timeZone, year: 'numeric' })
  } catch {
    throw invalid(`locale is not a locale, got ${String(args.locale)}`)
  }
  const range = `${shown.format(at)} to ${shown.format(new Date(end.getTime() - 1000))}`
  const tax = (price: ProrationPrice) => ({
    ...(price.taxCategory !== undefined ? { taxCategory: price.taxCategory } : {}),
    ...(price.taxRate !== undefined ? { taxRate: price.taxRate } : {}),
  })
  const lines: ProrationLine[] = []
  if (charge > 0n) {
    lines.push({ description: `${args.to.label ?? 'New plan'}, ${range}`, kind: 'charge', quantity: 1, unitAmount: Number(charge), ...tax(args.to) })
  }
  if (credit > 0n) {
    lines.push({
      description: `Credit for unused time on ${args.from.label ?? 'the current plan'}, ${range}`,
      kind: 'credit',
      quantity: 1,
      unitAmount: -Number(credit),
      ...tax(args.from),
    })
  }

  return {
    amountDue: Number(charge > credit ? charge - credit : 0n),
    at,
    charge: Number(charge),
    credit: Number(credit),
    creditLeft: Number(credit > charge ? credit - charge : 0n),
    currency,
    lines,
    period: { end, start },
    remaining: Number(remaining),
    total: Number(total),
    unit,
  }
}
