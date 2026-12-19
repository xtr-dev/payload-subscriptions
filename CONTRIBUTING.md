# Contributing

## Set-up

```sh
pnpm install
```

## Checks

```sh
pnpm typecheck
pnpm lint
pnpm knip
pnpm test        # SQLite, in temporary files
pnpm test:pack   # builds, packs and imports the tarball the way a host application would
pnpm test:upgrade  # builds, then upgrades a database that the last published version filled, see below
```

The same tests run on Postgres and MongoDB. Run one suite at a time: they share the database server.

```sh
docker run -d --name subscriptions-postgres -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55452:5432 timescale/timescaledb:2.17.2-pg16
DATABASE_URI=postgres://postgres:postgres@127.0.0.1:55452/postgres pnpm test:postgres

docker run -d --name subscriptions-mongo --ulimit nofile=64000 -p 127.0.0.1:57037:57037 mongo:7 --replSet rs0 --port 57037 --bind_ip_all
docker exec subscriptions-mongo mongosh --port 57037 --quiet --eval 'rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:57037" }] })'
DATABASE_URI='mongodb://127.0.0.1:57037/?replicaSet=rs0' pnpm test:mongo
```

Without `DATABASE_URI`, `pnpm test:mongo` starts an in-memory replica set. Remove the containers when you are done: `docker rm -f -v subscriptions-postgres subscriptions-mongo`.

The MongoDB URL needs `replicaSet`: without it Payload's adapter turns transactions off, and the tests would not cover the paths that read through a transaction.

CI also runs every suite on the oldest Payload the peer range allows (3.37.0).

### Upgrade test

`pnpm test:upgrade` builds the plugin and runs the upgrade test that the xtr-dev plugins share. A host application gets the last published version of the plugin, with billing and its test provider. That version stores two prices and a subscription that paid its first month, renewed into a second one and moved to the dearer price halfway through it (`upgrade-test/seed.mjs`). The move leaves an invoice with a credit line for the unused time.

The build then replaces that version and the schema is brought up to date. `upgrade-test/assert.mjs` reads every price, subscription, invoice and payment back and checks that nothing changed. It then renews the subscription with the build, through the payment method the old version saved.

```sh
pnpm test:upgrade                              # SQLite, with migrations and with schema push
pnpm test:upgrade --mode migrations            # one mode: migrations or push
DATABASE_ADAPTER=mongodb pnpm test:upgrade     # starts an in-memory replica set
DATABASE_ADAPTER=postgres pnpm test:upgrade    # starts a Postgres container with Docker
```

With `DATABASE_URI` the Postgres run uses that server and creates databases of its own on it, named `upgrade_test_…`. A failure names the phase it happened in. CI runs the test as the `Upgrade` jobs, one per database and mode. [The runner's README](https://github.com/xtr-dev/.github/blob/main/upgrade-test/README.md) describes the phases and the files in `upgrade-test/`.

## Changes that billing must make

This package uses billing's public API only. When it needs something billing does not offer, that goes into billing as a pull request of its own, small and generic. This package can use it after billing releases it. Then raise the peer range and the development dependency to that release.

The peer range starts at billing 0.20.0. That release has `getBillingCollections`, credit lines and saved payment methods (`payments.recurring`) for the test provider, Mollie and Stripe.

## Documentation

The README is also the page on npmjs.com, so it links to files in this repository with absolute URLs. The pages in `docs/` are for users of the plugin, except `docs/DESIGN.md`, which is for maintainers and reviewers. Write without contractions, in short paragraphs.

Write the README, the pages in `docs/` and code comments by [DOCS-STYLE.md](https://github.com/xtr-dev/.github/blob/main/DOCS-STYLE.md), the writing rule for all xtr-dev plugins. Run its checklist before you merge a documentation change and before every release.

## Pull requests and releases

Give a pull request a conventional-commit title (`fix: …`, `feat: …`, `docs: …`) and do not change the version in `package.json`. Pull requests are squash-merged, so the title becomes the commit message on `main`. Releases are cut with the manual "Release" workflow, which derives the version and `CHANGELOG.md` from the conventional commits on `main` since the last tag. The first release needs the owner's approval.
