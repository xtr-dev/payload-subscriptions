/**
 * A value as it is compared for "did this write change the field": relationships by id,
 * dates as instants, and empty values (`null`, `undefined`, a group of empty values) as
 * nothing. The admin panel sends every field back on save, so a field that is sent with the
 * value it has is not a change.
 */
const normalize = (value: unknown): unknown => {
  if (value === null || value === undefined || value === '') {
    return undefined
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? value : date.toISOString()
  }
  if (Array.isArray(value)) {
    return value.map(normalize)
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    // A populated relationship counts as its id.
    if ('id' in record && ('createdAt' in record || 'updatedAt' in record)) {
      return String(record.id)
    }
    const entries = Object.entries(record)
      .filter(([key]) => key !== 'id')
      .map(([key, entry]) => [key, normalize(entry)] as const)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1))
    return entries.length === 0 ? undefined : Object.fromEntries(entries)
  }
  if (typeof value === 'number') {
    return String(value)
  }
  return value
}

/** Whether `next` is another value than `previous`, by {@link normalize}. */
export const changed = (previous: unknown, next: unknown): boolean =>
  JSON.stringify(normalize(previous) ?? null) !== JSON.stringify(normalize(next) ?? null)
