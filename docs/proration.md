# Proration

`prorate` calculates what a plan change in the middle of a period costs. It needs no database
and no plugin, so it also works for a host that keeps its own plans and periods.
`changeSubscriptionPlan` uses it; see [Plan changes and cancellation](./managing.md).

## Example

A member pays EUR 15.00 a month for the Studio plan. On 18 December they move to the Kiln plan,
which costs EUR 30.00 a month. Their period runs from 1 December to 1 January.

```typescript
import { prorate } from '@xtr-dev/payload-subscriptions'

const proration = prorate({
  from: { amount: 1500, label: 'Studio plan', taxRate: 21 },
  to: { amount: 3000, label: 'Kiln plan', taxRate: 21 },
  period: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
  at: '2026-12-18T00:00:00Z',
  currency: 'EUR',
})
// proration.credit is 677: the unused 14 of 31 days of the Studio plan
// proration.charge is 1355: the same 14 days of the Kiln plan
// proration.amountDue is 678
```

Show `credit` and `amountDue` before the member pays. The period end does not change.

## What it returns

| Field | |
|---|---|
| `credit` | The current price for the remaining time |
| `charge` | The new price for the remaining time |
| `amountDue` | `charge` minus `credit`, and 0 when that is negative |
| `creditLeft` | `credit` minus `charge`, and 0 when that is negative. A downgrade leaves this, and you decide what to do with it |
| `lines` | Invoice lines: the charge, then the credit with a negative amount. A line of 0 is left out |
| `remaining`, `total`, `unit` | The time the calculation used |

Each line carries the `taxRate` or `taxCategory` of its own price. Billing calculates the tax
from them. Billing invoices that accept a negative credit line are planned and not released
yet.

## How it counts time

By default time is counted in whole seconds, from the moment of the change to the end of the
period. Only instants are compared, so the time zone of a date string does not matter.
Milliseconds are dropped.

With `unit: 'day'` time is counted in calendar days in `timeZone` (default `UTC`). The day of
the change counts as a remaining day. A day with a change to or from summer time is one day,
and 29 February is one day.

## How it rounds

Amounts are whole minor units of the currency: cents for EUR, yen for JPY. The credit and the
charge are each rounded to a whole unit. The default is `halfUp`: a half goes up. `down` and
`up` are the other choices, and they apply to both figures.

Both figures are rounded the same way, so two equal prices always give an equal credit and
charge, and nothing is due.

No floating point arithmetic takes part, so large amounts are exact.

## When it refuses

`prorate` throws a `ProrationError` with a `code`:

| `code` | When |
|---|---|
| `currency-mismatch` | `from.currency` or `to.currency` differs from `currency` |
| `period-ended` | The moment is at or after the end of the period |
| `period-not-started` | The moment is before the start of the period |
| `invalid-input` | An amount that is not a whole number of 0 or more, an unknown currency, time zone, unit or rounding, a date that is not a date, or a period that is empty |

## Options

| Option | Default | |
|---|---|---|
| `at` | Now | The moment of the change |
| `unit` | `'second'` | `'second'` or `'day'` |
| `timeZone` | `'UTC'` | Where days are counted, and the dates in the line descriptions |
| `rounding` | `'halfUp'` | `'halfUp'`, `'down'` or `'up'` |
| `locale` | `'en-GB'` | The language of the dates in the line descriptions |
| `from.label`, `to.label` | "the current plan", "New plan" | The plan names in the line descriptions |
