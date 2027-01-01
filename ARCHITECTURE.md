# Architecture

Truth Post reference implementation: bonded news claims whose accuracy is settled by external
decentralized dispute resolution (DDR) and whose relevance is scored by drafted, staked curators.
The specification revisions it implements are pinned in the README.

This repository holds the indexer and the two libraries it shares with the interface. This file
is the map; each part's invariants, boundary guarantees and rationale are in the linked document.

## Parts

| Part | Location | Owns | Detail |
|---|---|---|---|
| Content | `packages/content` | Canonical JSON, content identifiers, the policy and manifest schemas, linting, local gateways | [shared library](docs/architecture/shared-library.md) |
| Client library | `packages/sdk` | Contract bindings, chain reads, transaction preparation, the projection of chain events into the read model, and the single definition of feed eligibility and ranking | [shared library](docs/architecture/shared-library.md) |
| Indexer | `packages/indexer` | A replaceable process that follows the chain, stores the projected read model and serves it over HTTP | [indexer](docs/architecture/indexer.md) |

## What talks to what

The indexer depends on the client library and on content; the client library depends on the
contracts only through committed bindings generated from a contracts checkout. Packages import
one another by package name only.

Two other repositories surround this one. The contracts repository is the source of the bindings
and of the pool profile the client library mirrors; tests that deploy contracts find it through
`TRUTH_POST_CONTRACTS_DIR` and are skipped by name without it. The webapp repository carries a
copy of the two libraries and starts indexers from a checkout of this repository. The libraries
are changed here and copied there, never the other way.

The chain holds all canonical protocol state. Content gateways hold documents addressed by the
hash recorded on chain. An indexer holds a disposable projection that can be rebuilt from chain
events at any time. The bindings cover one version of the contracts: a
deployment of another version needs the revision of this repository made for it, since events this one does
not know are skipped. The deployment record a client accepts and the answers of an indexer follow that version too.

## Shared library and content

`packages/content` maps each document to an identifier that corresponds one to one with the hash
stored on chain. Every fetched document is verified against its identifier before use, from any
gateway. Evidence policies and the documents of a case are plain text that carry
their content as data and are refused when the two disagree; the other documents are canonical JSON. The court's jurors read the documents on public IPFS, so a gateway can front a pinning
service there. It acknowledges an upload only when the service holds the same identifier, and refuses
documents too large for that. Gateways that share a service host count as one independent copy. The
service's secret is sent to that service only and never to those who upload.

`packages/sdk` holds the deployment-keyed read model, exact-fraction arithmetic, the
versioned indexer API contract, the event projection, direct chain reads, transaction preparation,
and failover across read sources that labels which source answered and whether it was stale.
Before a wallet sends a prepared transaction, the library simulates it, estimates its gas at the pending block and adds a
reserve within the block's limit, because a change of stake costs more in a new Ethereum block than the estimate can show.

Feed eligibility and ranking are computed by one function in the client library. Every source
that builds a feed calls it with claims whose confidence is already evaluated at the read block, so sources given the same chain state return the same feed; a stale
source can still differ, and is labelled stale. Single records fall back to direct chain reads
when no indexer is healthy; feed listings are indexer-only.

## Indexer

`packages/indexer` follows the chain, applies the client library's event projection, and serves
the result over the API contract defined in the client library. It runs as its own process. It
holds no authority: any instance can be replaced or rebuilt, and a reader treats a stale or
failing one as a degraded source. While it rebuilds after a chain rollback it keeps serving its last
complete projection, so readers never get a partial feed but may briefly see records from abandoned
blocks.

## Decisions

Choices for these parts are in `docs/decisions`. The protocol documents (requirement
traceability, open questions, limitations) are kept with the contracts.
