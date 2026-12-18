# Payload Subscriptions

Recurring billing for [Payload CMS](https://payloadcms.com) 3, built on
[`@xtr-dev/payload-billing`](https://github.com/xtr-dev/payload-billing). A customer agrees once.
Each period is then charged through billing's providers (the test provider, Mollie and Stripe)
and recorded as a billing payment and invoice, with billing's invoice numbers and tax.

**Status: in development.** The package is not published yet. So far it has
[`prorate`](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/proration.md), the
calculation for plan changes; the plugin itself adds nothing yet.
What it will do, and in which order it is built, is in
[the design](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/DESIGN.md).

## Contents

- [What to know before adopting it](#what-to-know-before-adopting-it)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [More documentation](#more-documentation)
- [Development](#development)
- [License](#license)

## What to know before adopting it

- It needs `@xtr-dev/payload-billing`. Payments, invoices and refunds stay billing's
  collections; this package adds prices and subscriptions and charges through billing.
- The plugin charges renewals itself, for every provider. It does not use Stripe Subscriptions
  or Mollie Subscriptions.
- There is no pause in the first version.

## Requirements

| | |
|---|---|
| Payload | `^3.37.0` |
| `@xtr-dev/payload-billing` | `>=0.18.0` |
| Node.js | `^22.23.5`, `^24.22.3` or `>=26.13.1` |
| Database | SQLite, Postgres or MongoDB |

## Quick start

There is no quick start yet. It comes with the first release.

## More documentation

- [Plan changes and proration](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/proration.md)
- [Design](https://github.com/xtr-dev/payload-subscriptions/blob/main/docs/DESIGN.md), for
  maintainers and reviewers.

## Development

See [CONTRIBUTING.md](https://github.com/xtr-dev/payload-subscriptions/blob/main/CONTRIBUTING.md).

## License

MIT
