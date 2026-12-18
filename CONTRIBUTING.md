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

CI also runs every suite on the oldest Payload the peer range allows (3.37.0). The upgrade test that the xtr-dev plugins share is added after the first release, because it starts from the last published version.

## Changes that billing must make

This package uses billing's public API only. When it needs something billing does not offer, that goes into billing as a pull request of its own, small and generic. Until billing releases it, build and test against a packed tarball of billing's `main` branch: `vendor/payload-billing-main-<commit>.tgz`, the `@xtr-dev/payload-billing` development dependency. Replace it with the released version, and raise the peer range to that version, before the first release of this package. Billing 0.19.0 has `getBillingCollections` and credit lines; saved payment methods (`payments.recurring`, for the test provider, Mollie and Stripe) are on billing's `main` and not released yet.

## Documentation

The README is also the page on npmjs.com, so it links to files in this repository with absolute URLs. The pages in `docs/` are for users of the plugin, except `docs/DESIGN.md`, which is for maintainers and reviewers. Write without contractions, in short paragraphs.

Write the README, the pages in `docs/` and code comments by [DOCS-STYLE.md](https://github.com/xtr-dev/.github/blob/main/DOCS-STYLE.md), the writing rule for all xtr-dev plugins. Run its checklist before you merge a documentation change and before every release.

## Pull requests and releases

Give a pull request a conventional-commit title (`fix: …`, `feat: …`, `docs: …`) and do not change the version in `package.json`. Pull requests are squash-merged, so the title becomes the commit message on `main`. Releases are cut with the manual "Release" workflow, which derives the version and `CHANGELOG.md` from the conventional commits on `main` since the last tag. The first release needs the owner's approval.
