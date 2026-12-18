# Payload Subscriptions

<p align="center">
  <img src="https://raw.githubusercontent.com/xtr-dev/payload-subscriptions/main/docs/icon.svg" width="96" height="96" alt="">
</p>
<p align="center">
  <a href="https://github.com/xtr-dev/payload-subscriptions/actions/workflows/ci.yml"><img src="https://github.com/xtr-dev/payload-subscriptions/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="https://github.com/xtr-dev/payload-subscriptions/blob/main/LICENSE"><img src="https://img.shields.io/github/license/xtr-dev/payload-subscriptions" alt="License"></a>
</p>

Recurring billing for [Payload CMS](https://payloadcms.com) 3, for sites that already take
payments with [`@xtr-dev/payload-billing`](https://github.com/xtr-dev/payload-billing). A
customer pays the first period and agrees to later charges. The plugin then charges each
period with the saved payment method, through billing's test provider, Mollie or Stripe. Every
charge is a billing payment with a billing invoice, with billing's invoice numbers and tax.

The package is not published yet.

## Contents

- [Quick start](#quick-start)
- [Install](#install)
- [Limits](#limits)
- [Documentation](#documentation)
- [Development](#development)
- [License](#license)

## Quick start

Add the plugin after `billingPlugin`:

```typescript
import { billingPlugin, testProvider } from '@xtr-dev/payload-billing'
import { subscriptionsPlugin } from '@xtr-dev/payload-subscriptions'

export default buildConfig({
  // Your collections, database and secret
  plugins: [billingPlugin({ providers: [testProvider({ enabled: true })] }), subscriptionsPlugin()],
})
```

The admin panel then has a Prices and a Subscriptions collection. Create a price and start a
subscription on your server:

```typescript
import { settleTestPayment } from '@xtr-dev/payload-billing'
import { createSubscription, runRenewals } from '@xtr-dev/payload-subscriptions'

const price = await payload.create({
  collection: 'prices',
  data: { name: 'Studio plan', amount: 1500, currency: 'EUR', interval: 'month', taxRate: 21 },
})

const { subscription, payment } = await createSubscription(payload, {
  price: price.id,
  provider: 'test',
  customerInfo: { name: 'Ada Lovelace', email: 'ada@example.com' },
  billingAddress: { line1: 'Keizersgracht 1', city: 'Amsterdam', postalCode: '1015 CJ', country: 'NL' },
  at: new Date('2027-01-15T09:00:00Z'),
})
console.log(subscription.status) // incomplete, until the customer pays at payment.checkoutUrl

// In a test, pay without the checkout page
await settleTestPayment(payload, { paymentId: payment!.id, outcome: 'paid' })

const result = await runRenewals(payload, { now: new Date('2027-02-15T09:00:00Z') })
console.log(result.renewed.length) // 1
```

The subscription is `active` after the first payment. The renewal charged the period from 15
February to 15 March and created its invoice. Run `runRenewals` on a schedule, see
[Renewals](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/renewals.md).

## Install

```sh
pnpm add @xtr-dev/payload-subscriptions @xtr-dev/payload-billing
```

| | |
|---|---|
| Payload | `^3.37.0` |
| `@xtr-dev/payload-billing` | The first release after 0.19.0, which saves payment methods |
| Node.js | `^22.23.5`, `^24.22.3` or `>=26.13.1` |
| Database | SQLite, Postgres or MongoDB |

Billing's saved payment methods add three columns to the payments table. On Postgres or SQLite
with migrations, create a migration after you install, see billing's `UPGRADING.md`. The
plugin's own collections and fields need a migration as well.

## Limits

- It needs `@xtr-dev/payload-billing`. Payments, invoices and refunds stay billing's
  collections.
- The plugin charges renewals itself, for every provider. It does not use Stripe Subscriptions
  or Mollie Subscriptions, so their dashboards show single payments.
- A subscription has one price. There are no usage-based prices, add-ons or coupons.
- There is no pause.
- A customer can replace a payment method that failed, by paying the open invoice. Replacing
  the payment method of a subscription that is paid up is not supported.
- Renewals run when you call `runRenewals` or queue its job. Nothing runs by itself.

## Documentation

- [Prices and subscriptions](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/collections.md): the collections and the plugin options
- [Start a subscription](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/subscriptions.md)
- [Providers](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/providers.md): what differs with Mollie and Stripe
- [Renewals](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/renewals.md)
- [Failed payments and retries](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/dunning.md)
- [Plan changes and cancellation](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/managing.md)
- [Proration](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/proration.md)
- [Reference](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/reference.md): every export
- [Design](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/DESIGN.md), for maintainers

## Development

See [CONTRIBUTING.md](https://github.com/xtr-dev/payload-subscriptions/blob/main/CONTRIBUTING.md).

## License

MIT
