# Changelog

## [0.3.0](https://github.com/xtr-dev/payload-subscriptions/compare/v0.2.0...v0.3.0) - 2026-12-27

### Fixes
- report every status change, pass payload and req to hooks, close failed first payments ([#19](https://github.com/xtr-dev/payload-subscriptions/issues/19)) ([48a329c](https://github.com/xtr-dev/payload-subscriptions/commit/48a329c599058143030f399ba8ddf237c7eeed8f))

## [0.2.0](https://github.com/xtr-dev/payload-subscriptions/compare/v0.1.1...v0.2.0) - 2026-12-19

### Fixes
- **renewals:** finish a renewal charge that a stopped run left open ([#16](https://github.com/xtr-dev/payload-subscriptions/issues/16)) ([844b058](https://github.com/xtr-dev/payload-subscriptions/commit/844b05867c64bc3551046362a1aaf4ea449df202))

### Other
- **collections:** list the renewal charge fields, pendingUpgrade and subscriptionRenewal ([#17](https://github.com/xtr-dev/payload-subscriptions/issues/17)) ([6afae6d](https://github.com/xtr-dev/payload-subscriptions/commit/6afae6d313379d1c5fb6fc263ffd818a3f494415))
- fix findings from the third docs review ([#15](https://github.com/xtr-dev/payload-subscriptions/issues/15)) ([1407320](https://github.com/xtr-dev/payload-subscriptions/commit/14073202f07fd5993de9b5098d0f5cf60083d9d1))

## [0.1.1](https://github.com/xtr-dev/payload-subscriptions/compare/v0.1.0...v0.1.1) - 2026-12-19

### Other
- fix findings from the live docs review ([#14](https://github.com/xtr-dev/payload-subscriptions/issues/14)) ([b44872b](https://github.com/xtr-dev/payload-subscriptions/commit/b44872b6ff69be2f256b127e095406732bf742cd))
- run the shared upgrade test from 0.1.0 ([#13](https://github.com/xtr-dev/payload-subscriptions/issues/13)) ([fdf37e6](https://github.com/xtr-dev/payload-subscriptions/commit/fdf37e6d67ed5d0f34b88d99144bea98b5506318))

## [0.1.0] - 2026-12-19

### Features
- require @xtr-dev/payload-billing 0.20 ([#12](https://github.com/xtr-dev/payload-subscriptions/issues/12)) ([ef43132](https://github.com/xtr-dev/payload-subscriptions/commit/ef43132c424ce5429cc61285bd98bcf72d486df9))
- documentation for the first release, reviewed against DOCS-STYLE.md ([#11](https://github.com/xtr-dev/payload-subscriptions/issues/11)) ([dedc6b2](https://github.com/xtr-dev/payload-subscriptions/commit/dedc6b2f7fe73fd0bbdf5be1336c9900c235ebc9))
- subscriptions on Mollie and Stripe ([#10](https://github.com/xtr-dev/payload-subscriptions/issues/10)) ([b0b4275](https://github.com/xtr-dev/payload-subscriptions/commit/b0b427593ca45e59cad6990c2bceff0c7e5602af))
- plan changes with an upgrade paying the difference, cancellation and status ([#9](https://github.com/xtr-dev/payload-subscriptions/issues/9)) ([bde0c81](https://github.com/xtr-dev/payload-subscriptions/commit/bde0c81a6e68de4133ef230837300c8dada77bcb))
- dunning: retries on a schedule, unpaid or canceled when they run out, and hooks for the host ([#8](https://github.com/xtr-dev/payload-subscriptions/issues/8)) ([18e0ff0](https://github.com/xtr-dev/payload-subscriptions/commit/18e0ff08c1292591e46949bebb0f03ac647e59c6))
- runRenewals and its job task: each ended period charged once through the saved payment method ([#7](https://github.com/xtr-dev/payload-subscriptions/issues/7)) ([e3a534b](https://github.com/xtr-dev/payload-subscriptions/commit/e3a534b2fa632de3fee30974731b59819f7b2351))
- createSubscription, the first invoice and payment, and periods counted from an anchor ([#6](https://github.com/xtr-dev/payload-subscriptions/issues/6)) ([5dd6114](https://github.com/xtr-dev/payload-subscriptions/commit/5dd6114075ca8523625a26a8abe4904865202608))
- prices and subscriptions collections, with fields on billing's payments and invoices ([#4](https://github.com/xtr-dev/payload-subscriptions/issues/4)) ([7b92c98](https://github.com/xtr-dev/payload-subscriptions/commit/7b92c98985c0c6ca2e699d89e75126ffd9a68138))
- prorate, the calculation for a plan change within a period ([#3](https://github.com/xtr-dev/payload-subscriptions/issues/3)) ([f26b1d7](https://github.com/xtr-dev/payload-subscriptions/commit/f26b1d7212dca7e7fedb55c14642fd572c0c8880))

### Other
- link the shared documentation style rule ([#5](https://github.com/xtr-dev/payload-subscriptions/issues/5)) ([9e284f8](https://github.com/xtr-dev/payload-subscriptions/commit/9e284f8207b4a798dcb0b4c408e257d12ec29750))
- repository set-up ([#2](https://github.com/xtr-dev/payload-subscriptions/issues/2)) ([f154e98](https://github.com/xtr-dev/payload-subscriptions/commit/f154e98f92f9c924808d69c0256d564b57a077f4))
- design of subscriptions on top of billing ([#1](https://github.com/xtr-dev/payload-subscriptions/issues/1)) ([0b350c6](https://github.com/xtr-dev/payload-subscriptions/commit/0b350c602ed4793ef5f3bf02b71b3fcbae31cdd9))
- licence, workflows for pull requests and Dependabot ([a36be93](https://github.com/xtr-dev/payload-subscriptions/commit/a36be9304938722ec4dbb2268eec8e24b36dcfeb))
