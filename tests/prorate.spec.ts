// The proration calculation on its own, without a database.
import { describe, expect, test } from 'vitest'

import { prorate, ProrationError } from '../src/index.js'

const december = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' }
const DECEMBER_SECONDS = 31 * 24 * 60 * 60

const refusedWith = (code: ProrationError['code'], run: () => unknown) => {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(ProrationError)
  expect((caught as ProrationError).code).toBe(code)
}

describe('prorate by seconds', () => {
  test('an upgrade halfway through December', () => {
    const result = prorate({
      at: '2026-12-18T00:00:00Z',
      currency: 'EUR',
      from: { amount: 1500, label: 'Studio plan' },
      period: december,
      to: { amount: 3000, label: 'Kiln plan' },
    })
    // 14 of 31 days remain: 1500 × 14 / 31 = 677.42 and 3000 × 14 / 31 = 1354.84.
    expect(result).toMatchObject({ amountDue: 678, charge: 1355, credit: 677, creditLeft: 0, remaining: 14 * 86400, total: DECEMBER_SECONDS, unit: 'second' })
    expect(result.lines).toEqual([
      { description: 'Kiln plan, 18 Dec 2026 to 31 Dec 2026', kind: 'charge', quantity: 1, unitAmount: 1355 },
      { description: 'Credit for unused time on Studio plan, 18 Dec 2026 to 31 Dec 2026', kind: 'credit', quantity: 1, unitAmount: -677 },
    ])
  })

  test('on the first second of the period the whole of both prices counts', () => {
    const result = prorate({ at: december.start, currency: 'EUR', from: { amount: 1500 }, period: december, to: { amount: 3000 } })
    expect(result).toMatchObject({ amountDue: 1500, charge: 3000, credit: 1500, remaining: DECEMBER_SECONDS })
  })

  test('on the last second of the period one second is left', () => {
    const result = prorate({ at: '2026-12-31T23:59:59Z', currency: 'EUR', from: { amount: 1500 }, period: december, to: { amount: 3000 } })
    expect(result).toMatchObject({ amountDue: 0, charge: 0, credit: 0, remaining: 1 })
    expect(result.lines).toEqual([])
  })

  test('a large price on the last second is still exact', () => {
    const result = prorate({
      at: '2026-12-31T23:59:59Z',
      currency: 'EUR',
      from: { amount: 0 },
      period: december,
      to: { amount: DECEMBER_SECONDS * 1000 },
    })
    expect(result.charge).toBe(1000)
  })

  test('the same price costs nothing, whatever the moment', () => {
    for (const at of ['2026-12-01T00:00:01Z', '2026-12-10T13:37:11Z', '2026-12-31T12:00:00Z']) {
      const result = prorate({ at, currency: 'EUR', from: { amount: 999 }, period: december, to: { amount: 999 } })
      expect(result.amountDue).toBe(0)
      expect(result.creditLeft).toBe(0)
      expect(result.credit).toBe(result.charge)
    }
  })

  test('a downgrade leaves a credit and nothing to pay', () => {
    const result = prorate({ at: '2026-12-17T00:00:00Z', currency: 'EUR', from: { amount: 3100 }, period: december, to: { amount: 1550 } })
    // 15 of 31 days: 1500 and 750.
    expect(result).toMatchObject({ amountDue: 0, charge: 750, credit: 1500, creditLeft: 750 })
  })

  test('moments with different offsets for the same instant give the same result', () => {
    const utc = prorate({ at: '2026-12-18T00:00:00Z', currency: 'EUR', from: { amount: 1500 }, period: december, to: { amount: 3000 } })
    const amsterdam = prorate({
      at: '2026-12-18T01:00:00+01:00',
      currency: 'EUR',
      from: { amount: 1500 },
      period: { end: new Date('2027-01-01T00:00:00Z'), start: '2026-11-30T19:00:00-05:00' },
      to: { amount: 3000 },
    })
    expect(amsterdam).toMatchObject({ amountDue: utc.amountDue, charge: utc.charge, credit: utc.credit })
  })

  test('milliseconds are dropped', () => {
    const result = prorate({ at: '2026-12-31T23:59:59.999Z', currency: 'EUR', from: { amount: 0 }, period: december, to: { amount: DECEMBER_SECONDS } })
    expect(result.remaining).toBe(1)
  })
})

describe('rounding', () => {
  // 100 × 1 / 3 = 33.33 and 200 × 1 / 3 = 66.67; 1 / 2 of 1 is exactly a half.
  const thirds = { end: '2026-01-01T00:00:03Z', start: '2026-01-01T00:00:00Z' }
  const at = '2026-01-01T00:00:02Z'

  test('half up by default, a half going up', () => {
    expect(prorate({ at, currency: 'EUR', from: { amount: 100 }, period: thirds, to: { amount: 200 } })).toMatchObject({ charge: 67, credit: 33 })
    const half = prorate({ at: '2026-01-01T00:00:01Z', currency: 'EUR', from: { amount: 1 }, period: { end: thirds.start.replace(':00Z', ':02Z'), start: thirds.start }, to: { amount: 3 } })
    expect(half).toMatchObject({ charge: 2, credit: 1 })
  })

  test('down and up apply to both figures', () => {
    expect(prorate({ at, currency: 'EUR', from: { amount: 100 }, period: thirds, rounding: 'down', to: { amount: 200 } })).toMatchObject({ charge: 66, credit: 33 })
    expect(prorate({ at, currency: 'EUR', from: { amount: 100 }, period: thirds, rounding: 'up', to: { amount: 200 } })).toMatchObject({ charge: 67, credit: 34 })
  })

  test('a currency without decimals rounds to whole units', () => {
    const result = prorate({ at: '2026-12-18T00:00:00Z', currency: 'jpy', from: { amount: 1000, label: 'Basic' }, period: december, to: { amount: 2000, label: 'Pro' } })
    expect(result).toMatchObject({ charge: 903, credit: 452, currency: 'JPY' })
  })
})

describe('prorate by days', () => {
  test('counts calendar days in the time zone, so a DST change moves nothing', () => {
    // Europe/Amsterdam goes to summer time on 28 March 2027: that day has 23 hours.
    const period = { end: '2027-03-31T22:00:00Z', start: '2027-02-28T23:00:00Z' } // 1 March to 1 April, Amsterdam
    const result = prorate({ at: '2027-03-29T10:00:00Z', currency: 'EUR', from: { amount: 3100 }, period, timeZone: 'Europe/Amsterdam', to: { amount: 6200 }, unit: 'day' })
    // 29, 30 and 31 March remain of 31 days.
    expect(result).toMatchObject({ charge: 600, credit: 300, remaining: 3, total: 31, unit: 'day' })
  })

  test('29 February counts as a day', () => {
    const period = { end: '2028-03-01T00:00:00Z', start: '2028-02-01T00:00:00Z' }
    const result = prorate({ at: '2028-02-29T08:00:00Z', currency: 'EUR', from: { amount: 0 }, period, to: { amount: 2900 }, unit: 'day' })
    expect(result).toMatchObject({ charge: 100, remaining: 1, total: 29 })
  })

  test('the day of the change counts as remaining', () => {
    const result = prorate({ at: '2026-12-01T23:59:59Z', currency: 'EUR', from: { amount: 3100 }, period: december, to: { amount: 3100 }, unit: 'day' })
    expect(result.remaining).toBe(31)
  })

  test('the date is read in the time zone', () => {
    // 23:30 UTC on 17 December is already 18 December in Amsterdam.
    const at = '2026-12-17T23:30:00Z'
    const period = { end: '2026-12-31T23:00:00Z', start: '2026-11-30T23:00:00Z' }
    expect(prorate({ at, currency: 'EUR', from: { amount: 0 }, period, timeZone: 'Europe/Amsterdam', to: { amount: 3100 }, unit: 'day' }).remaining).toBe(14)
    expect(prorate({ at, currency: 'EUR', from: { amount: 0 }, period: december, to: { amount: 3100 }, unit: 'day' }).remaining).toBe(15)
  })
})

describe('lines', () => {
  test('carry the tax of their own price', () => {
    const result = prorate({
      at: '2026-12-18T00:00:00Z',
      currency: 'EUR',
      from: { amount: 1500, label: 'Old', taxRate: 9 },
      period: december,
      to: { amount: 3000, label: 'New', taxCategory: 'standard' },
    })
    expect(result.lines.map(({ kind, taxCategory, taxRate }) => ({ kind, taxCategory, taxRate }))).toEqual([
      { kind: 'charge', taxCategory: 'standard', taxRate: undefined },
      { kind: 'credit', taxCategory: undefined, taxRate: 9 },
    ])
  })

  test('a credit larger than the charge is still one line each', () => {
    const result = prorate({ at: '2026-12-18T00:00:00Z', currency: 'EUR', from: { amount: 3000 }, period: december, to: { amount: 100 } })
    expect(result.lines.map((line) => line.unitAmount)).toEqual([45, -1355])
    expect(result).toMatchObject({ amountDue: 0, creditLeft: 1310 })
  })

  test('default labels, and a free price has no line', () => {
    const result = prorate({ at: '2026-12-18T00:00:00Z', currency: 'EUR', from: { amount: 0 }, period: december, to: { amount: 3100 } })
    expect(result.lines).toEqual([{ description: 'New plan, 18 Dec 2026 to 31 Dec 2026', kind: 'charge', quantity: 1, unitAmount: 1400 }])
  })
})

describe('refusals', () => {
  const base = { at: '2026-12-18T00:00:00Z', currency: 'EUR', from: { amount: 1500 }, period: december, to: { amount: 3000 } }

  test('a period that has ended', () => {
    refusedWith('period-ended', () => prorate({ ...base, at: december.end }))
    refusedWith('period-ended', () => prorate({ ...base, at: '2027-02-01T00:00:00Z' }))
  })

  test('a period that has not started', () => {
    refusedWith('period-not-started', () => prorate({ ...base, at: '2026-11-30T23:59:59Z' }))
  })

  test('a price in another currency', () => {
    refusedWith('currency-mismatch', () => prorate({ ...base, to: { amount: 3000, currency: 'USD' } }))
    refusedWith('currency-mismatch', () => prorate({ ...base, from: { amount: 1500, currency: 'GBP' } }))
    expect(prorate({ ...base, from: { amount: 1500, currency: 'eur' } }).currency).toBe('EUR')
  })

  test.each([
    ['a fractional amount', { from: { amount: 1.5 } }],
    ['a negative amount', { to: { amount: -1 } }],
    ['an amount that is text', { to: { amount: '3000' } }],
    ['an unknown currency', { currency: 'EURO' }],
    ['a date that is not a date', { at: 'tomorrow' }],
    ['an end before the start', { period: { end: december.start, start: december.end } }],
    ['an empty period', { period: { end: december.start, start: december.start } }],
    ['an unknown time zone', { timeZone: 'Mars/Olympus', unit: 'day' }],
    ['an unknown unit', { unit: 'hour' }],
    ['an unknown rounding', { rounding: 'banker' }],
  ])('%s', (_name, change) => {
    refusedWith('invalid-input', () => prorate({ ...base, ...change } as never))
  })

  test('at defaults to now', () => {
    const now = Date.now()
    const result = prorate({ ...base, at: undefined, period: { end: new Date(now + 1000 * 1000), start: new Date(now - 1000 * 1000) } })
    expect(result.remaining).toBeGreaterThan(990)
    expect(result.remaining).toBeLessThanOrEqual(1001)
  })
})
