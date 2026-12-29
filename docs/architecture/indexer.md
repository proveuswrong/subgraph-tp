# Indexer

Part of the [architecture map](../../ARCHITECTURE.md).

`packages/indexer/src/projection` pairs the browser-safe event projection in
`@truth-post/sdk/projection` with a stateful `ProjectionStore` (`ReadModel`) and a JSON-RPC
`createChainFollower`. `ProjectionStore` holds each deployment's decoded logs, the clocks of
its head, event and requested snapshot blocks, and chain-head lag in process-local memory, caching the merged read dataset between
updates, overlaying each deployment's lag onto both `getPool().health`
and `getPoolHealth()`, and reporting overall lag as the maximum across tracked deployments.
Historical snapshots (`getSnapshotAt(block)`) skip deployments not yet deployed at `block`, replay
`projectDeploymentEvents` up to each deployment's clamped snapshot block (`min(block, headBlock)`),
overlay each deployment's live chain head and lag onto snapshot pool health (`getPool().health` and
`getPoolHealth()`), and return `null` when the exact clock of that block is unavailable. `createChainFollower` polls
with uncached `eth_blockNumber`, delegates bounded log windows to `readDeploymentEvents`, verifies
checkpoint block hashes before and after each window to detect chain rollbacks or reorganizations
(replaying from `deploymentBlock` on height drop, `BlockNotFoundError`, or hash mismatch, without
discarding state on transient transport errors). The store collects a replay apart from the served
logs and swaps it in when complete, so readers never see a partial projection; until then they may
see records from abandoned blocks. The follower honors `stopFollowing` pauses
while tracking lag, and supports deterministic `resetAndReplay()`.

`packages/indexer/src/server` serves the versioned JSON read API derived from `INDEXER_ROUTES` in
`@truth-post/sdk` (validating outgoing payloads against each route's declared schema and encoding
them with `encodeWireJson`), querying any `ReadModel` (extending `@truth-post/sdk`'s `ReadSource`
with optional follow-pause, historical snapshot and claim-listing hooks). Opt-in fault switches
(`failRequests`, `stopFollowing`, `serveStaleBlocks`) are held in per-server memory and mutated over
`POST /v1/admin/faults`; the boundary rejects fault mutations with `403` unless explicitly enabled
at server startup, and rejects `stopFollowing` or positive `serveStaleBlocks` when unsupported by
the read model. Health reports the served view's lag as the larger of the read model's own lag and
the overall chain head minus the served head; for `ProjectionStore` that is the maximum across
tracked deployments. Verified claim-manifest search fetches `ClaimManifest` blobs through
`@truth-post/content`'s verify-before-use client and caches immutable verified manifests in
per-resolver memory.

`packages/indexer/src/cli.ts` (`@truth-post/indexer/cli`) is the runnable process entry point. It
parses CLI flags and environment-variable fallbacks from one option table, validates the deployment
record with `parseDeploymentConfig`, creates an optional instance state directory, wires
gateway-backed manifest search when gateways are supplied, and defaults to a live `ProjectionStore`
backed by `createChainFollower` when an RPC URL is configured (performing an initial sync before
advertising readiness, polling in the background, catching up immediately when `stopFollowing` clears,
and stopping the follower on server shutdown). Callers can override the read model through the
`createReadModel` option.
