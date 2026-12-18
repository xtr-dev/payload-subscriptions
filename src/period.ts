/** The length of one period of a price. */
export interface PeriodLength {
  interval: 'day' | 'month' | 'week' | 'year'
  intervalCount: number
}

interface WallClock {
  day: number
  hour: number
  millisecond: number
  minute: number
  month: number
  second: number
  year: number
}

const formats = new Map<string, Intl.DateTimeFormat>()

/** The date and time on the wall in `timeZone` at `instant`. */
const wallClock = (instant: Date, timeZone: string): WallClock => {
  let format = formats.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      day: 'numeric',
      hour: 'numeric',
      hourCycle: 'h23',
      minute: 'numeric',
      month: 'numeric',
      second: 'numeric',
      timeZone,
      year: 'numeric',
    })
    formats.set(timeZone, format)
  }
  const parts = Object.fromEntries(format.formatToParts(instant).map((part) => [part.type, Number(part.value)]))
  return {
    day: parts.day,
    hour: parts.hour,
    millisecond: instant.getUTCMilliseconds(),
    minute: parts.minute,
    month: parts.month,
    second: parts.second,
    year: parts.year,
  }
}

const asUtc = (wall: WallClock): number => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, wall.millisecond)

/**
 * The instant at which the wall in `timeZone` shows `wall`. A time that does not exist (in the
 * hour skipped by a change to summer time) moves forward with the clock; a time that exists
 * twice is the first of the two.
 */
const fromWallClock = (wall: WallClock, timeZone: string): Date => {
  const target = asUtc(wall)
  let guess = target
  for (let step = 0; step < 3; step += 1) {
    const offset = asUtc(wallClock(new Date(guess), timeZone)) - guess
    guess = target - offset
  }
  return new Date(guess)
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate()

/**
 * The end of period `n` (1 for the first) of a subscription whose first period started at
 * `anchor`. Counted from the anchor each time, not from the previous end, so the dates never
 * drift: a monthly subscription started on 31 January ends its periods on 28 or 29 February,
 * then 31 March. Days, weeks, months and years are calendar units in `timeZone` (UTC by
 * default), so the time of day stays the same on the wall across a change to summer time.
 */
export const periodEnd = (anchor: Date, length: PeriodLength, n: number, timeZone = 'UTC'): Date => {
  const wall = wallClock(anchor, timeZone)
  const units = length.intervalCount * n
  if (length.interval === 'day' || length.interval === 'week') {
    const days = units * (length.interval === 'week' ? 7 : 1)
    const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + days))
    return fromWallClock({ ...wall, day: date.getUTCDate(), month: date.getUTCMonth() + 1, year: date.getUTCFullYear() }, timeZone)
  }
  const months = units * (length.interval === 'year' ? 12 : 1)
  const index = wall.year * 12 + (wall.month - 1) + months
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  return fromWallClock({ ...wall, day: Math.min(wall.day, daysInMonth(year, month)), month, year }, timeZone)
}
