// Period ends, counted from the subscription's anchor so a late renewal never shifts them.
import { describe, expect, test } from 'vitest'

import { periodEnd } from '../src/period.js'

const iso = (date: Date) => date.toISOString()

describe('periodEnd', () => {
  test('a month keeps the day of the anchor, or the last day of a shorter month', () => {
    const anchor = new Date('2027-01-31T10:00:00Z')
    const month = { interval: 'month', intervalCount: 1 } as const
    expect([1, 2, 3, 4].map((n) => iso(periodEnd(anchor, month, n)))).toEqual([
      '2027-02-28T10:00:00.000Z',
      '2027-03-31T10:00:00.000Z',
      '2027-04-30T10:00:00.000Z',
      '2027-05-31T10:00:00.000Z',
    ])
  })

  test('29 February in a leap year', () => {
    expect(iso(periodEnd(new Date('2028-01-31T00:00:00Z'), { interval: 'month', intervalCount: 1 }, 1))).toBe('2028-02-29T00:00:00.000Z')
    const leapDay = new Date('2028-02-29T00:00:00Z')
    expect(iso(periodEnd(leapDay, { interval: 'year', intervalCount: 1 }, 1))).toBe('2029-02-28T00:00:00.000Z')
    expect(iso(periodEnd(leapDay, { interval: 'year', intervalCount: 1 }, 4))).toBe('2032-02-29T00:00:00.000Z')
  })

  test('days, weeks and counts', () => {
    const anchor = new Date('2026-12-18T12:00:00Z')
    expect(iso(periodEnd(anchor, { interval: 'day', intervalCount: 1 }, 1))).toBe('2026-12-19T12:00:00.000Z')
    expect(iso(periodEnd(anchor, { interval: 'week', intervalCount: 2 }, 1))).toBe('2027-01-01T12:00:00.000Z')
    expect(iso(periodEnd(anchor, { interval: 'month', intervalCount: 3 }, 2))).toBe('2027-06-18T12:00:00.000Z')
  })

  test('keeps the local time across a change to summer time', () => {
    // 1 March 2027, midnight in Amsterdam (UTC+1); 1 April is in summer time (UTC+2).
    const anchor = new Date('2027-02-28T23:00:00Z')
    expect(iso(periodEnd(anchor, { interval: 'month', intervalCount: 1 }, 1, 'Europe/Amsterdam'))).toBe('2027-03-31T22:00:00.000Z')
    expect(iso(periodEnd(anchor, { interval: 'day', intervalCount: 30 }, 1, 'Europe/Amsterdam'))).toBe('2027-03-30T22:00:00.000Z')
    // In UTC the same month is one hour longer.
    expect(iso(periodEnd(anchor, { interval: 'month', intervalCount: 1 }, 1))).toBe('2027-03-28T23:00:00.000Z')
  })
})
