# Truth Post indexer

The read service of the Truth Post reference implementation, with the shared client library and
content library it is built on.

Truth Post is a news-curation protocol that keeps accuracy and relevance apart: authors bond
content-addressed claims with ether, challengers dispute them before an external decentralized
dispute resolution (DDR) provider, and drafted curators who stake a utility token score relevance
in a commit and reveal game.

This is a research prototype for local development. Running it validates nothing about the
protocol's incentives, decentralization, security or readiness for production. It uses synthetic
accounts, a test token and a mock arbitrator that is not decentralized adjudication.

## Specification

The implementation follows two repositories, each at one pinned revision:

- [manuscript-decentralized-curation](https://github.com/0xferit/manuscript-decentralized-curation/tree/1960ff081da98a731bee1cae9866a1644c87a932), the specification
- [decentralized-curation](https://github.com/0xferit/decentralized-curation/tree/e215218413c052747bc9f3a7205a094d434fa6dc), the workshop demonstration, simplified and not normative

Within the specification repository, the foundational paper governs shared mechanism rules, the
Truth Post blueprint governs news-specific rules, and the public-goods companion manuscript with
its source record governs public-goods rules only and is consulted for shared decisions. The
report on the 2023 deployment is historical context, not the target.

## The three repositories

The reference implementation is three repositories: the contracts (with the protocol documents:
requirement traceability, open questions and limitations), this one, and the webapp (the
interface, the local stack and the end-to-end tests).

`packages/sdk` and `packages/content` are shared with the webapp, which carries a copy. This
repository holds the origin: change them here, then synchronize the copy from the webapp
repository, which records the commit it was taken from.

The webapp's local stack finds a checkout of this repository through the `TRUTH_POST_INDEXER_DIR`
environment variable, set to the `packages/indexer` directory here.

## Requirements

pnpm 10. pnpm runs every script on the Node version pinned in the workspace file. Foundry and a
checkout of the contracts repository are needed only for the tests that deploy to a local chain
and for regenerating the contract bindings.

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint
pnpm test
```

Tests that need the contracts are skipped by name unless the `TRUTH_POST_CONTRACTS_DIR`
environment variable is set; the README of the contracts repository says what to set it to.
With the same variable set, `pnpm gen:abis` regenerates the committed contract bindings.

## Run an indexer

```sh
pnpm --filter @truth-post/indexer start --deployment <deployment record> --rpc-url <url> \
  --port <port> --data-dir <directory> --gateway-url <content gateway>
```

It follows the chain from the deployment block, rebuilds its read model after a rollback, and
serves the versioned read API defined in the client library. It holds no authority: any instance
can be stopped, replaced or rebuilt from the chain. The webapp repository's local stack starts
two of them for you.

## Layout

- `packages/indexer`: the chain follower, the store and the HTTP server.
- `packages/sdk`: contract bindings, the event projection, direct chain reads, transaction
  preparation, the read API contract and the single definition of feed eligibility and ranking.
- `packages/content`: canonical documents, content identifiers, policy schemas and the local
  content gateway.

[ARCHITECTURE.md](ARCHITECTURE.md) maps the parts. [docs/traceability-evidence.csv](docs/traceability-evidence.csv)
lists, by requirement identifier, the modules and tests here that the traceability matrix kept
with the contracts counts as evidence.

## Licence

[MIT](LICENSE).
