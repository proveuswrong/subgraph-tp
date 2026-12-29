import {
	API_VERSION,
	type BlockClock,
	type Claim,
	createInMemoryReadSource,
	type DecodedLogEvent,
	type DeploymentConfig,
	type IndexerHealth,
	type InMemoryDataset,
	type PoolHealth,
	projectDeploymentEvents,
	type ReadSource,
	recordDeploymentLog,
} from "@truth-post/sdk";
import type { Address } from "viem";
import type { ReadModel } from "../server/read-model.ts";
import type { BlockClockResolver } from "./block-clock.ts";

const ZERO_BIGINT = 0n;

function minBigInt(a: bigint, b: bigint): bigint {
	if (a <= b) {
		return a;
	}
	return b;
}

function maxBigInt(a: bigint, b: bigint): bigint {
	if (a >= b) {
		return a;
	}
	return b;
}

export interface ProjectionStoreOptions {
	readonly indexerId?: string;
	readonly deployments: readonly DeploymentConfig[];
	readonly onFollowPausedChanged?: (paused: boolean) => void | Promise<void>;
	readonly resolveBlockClock?: BlockClockResolver;
}

interface DeploymentLogBook {
	readonly config: DeploymentConfig;
	readonly events: Map<string, DecodedLogEvent>;
	readonly blockClocks: Map<bigint, BlockClock>;
	headBlock: bigint;
	chainHeadBlock: bigint;
}

function createLogBook(config: DeploymentConfig): DeploymentLogBook {
	const initialHead = BigInt(config.deploymentBlock);
	return {
		config,
		events: new Map(),
		blockClocks: new Map(),
		headBlock: initialHead,
		chainHeadBlock: initialHead,
	};
}

export interface ProjectionStore extends Required<ReadModel> {
	/** `blockClocks` holds the clock of `headBlock` and of any other block worth keeping. */
	recordLogs(
		deploymentId: string,
		events: readonly DecodedLogEvent[],
		headBlock: bigint,
		blockClocks: ReadonlyMap<bigint, BlockClock>,
		chainHeadBlock?: bigint,
	): void;
	recordChainHead(deploymentId: string, chainHeadBlock: bigint): void;
	recordSyncError(message: string): void;
	clearSyncError(): void;
	/** Collects later logs apart from the served ones, which stay served until `completeReplay`. */
	beginReplay(deploymentId: string): void;
	/** Serves the replayed logs in place of the previous ones; does nothing without a replay. */
	completeReplay(deploymentId: string): void;
	isFollowPaused(): boolean;
	getDeploymentHeadBlock(deploymentId: string): bigint;
}

async function resolveExactBlockClock(
	book: DeploymentLogBook,
	block: bigint,
	isServedWithoutReplay: () => boolean,
	resolver?: ProjectionStoreOptions["resolveBlockClock"],
): Promise<BlockClock | null> {
	const exact = book.blockClocks.get(block);
	if (exact !== undefined) {
		return exact;
	}
	if (resolver === undefined) {
		return null;
	}
	const resolved = await resolver(book.config.deploymentId, block);
	if (resolved === null || !isServedWithoutReplay()) {
		return null;
	}
	book.blockClocks.set(block, resolved);
	return resolved;
}

function filterClaimsForScope(
	claims: readonly Claim[],
	defaultDeploymentId: string,
	deploymentId?: string,
	poolId?: bigint,
): Claim[] {
	const targetDep = deploymentId ?? defaultDeploymentId;
	return claims.filter(
		(claim) =>
			claim.deploymentId === targetDep &&
			(poolId === undefined || claim.poolId === poolId),
	);
}

function advanceChainHead(book: DeploymentLogBook, candidate: bigint): void {
	if (candidate > book.chainHeadBlock) {
		book.chainHeadBlock = candidate;
	}
}

function computeHeadLag(
	headBlock: bigint,
	recordedChainHead: bigint,
): { readonly chainHeadBlock: bigint; readonly lagBlocks: bigint } {
	const chainHeadBlock = maxBigInt(recordedChainHead, headBlock);
	return {
		chainHeadBlock,
		lagBlocks: chainHeadBlock - headBlock,
	};
}

function mergeDatasets(
	indexerId: string,
	datasets: readonly InMemoryDataset[],
	overallHeadBlock: bigint,
): InMemoryDataset {
	const receivingAddresses = new Map<string, Address>();
	const deploymentTimestamps: Record<string, bigint> = {};
	for (const dataset of datasets) {
		if (dataset.receivingAddresses !== undefined) {
			for (const [key, value] of dataset.receivingAddresses.entries()) {
				receivingAddresses.set(key, value);
			}
		}
		if (dataset.deploymentTimestamps !== undefined) {
			for (const [depId, timestamp] of Object.entries(
				dataset.deploymentTimestamps,
			)) {
				deploymentTimestamps[depId] = timestamp;
			}
		}
	}

	return {
		indexerId,
		currentBlock: overallHeadBlock,
		deployments: datasets.flatMap((dataset) => dataset.deployments),
		pools: datasets.flatMap((dataset) => dataset.pools),
		budgets: datasets.flatMap((dataset) => dataset.budgets),
		claims: datasets.flatMap((dataset) => dataset.claims),
		evidence: datasets.flatMap((dataset) => dataset.evidence),
		challenges: datasets.flatMap((dataset) => dataset.challenges),
		disputes: datasets.flatMap((dataset) => dataset.disputes),
		stakes: datasets.flatMap((dataset) => dataset.stakes),
		rounds: datasets.flatMap((dataset) => dataset.rounds),
		appealChains: datasets.flatMap((dataset) => dataset.appealChains),
		reputations: datasets.flatMap((dataset) => dataset.reputations),
		entitlements: datasets.flatMap((dataset) => dataset.entitlements),
		manifests: datasets.flatMap((dataset) => dataset.manifests),
		receivingAddresses,
		deploymentTimestamps,
	};
}

function wrapReadSourceWithClaims(
	source: ReadSource,
	claims: readonly Claim[],
	defaultDeploymentId: string,
	attachLag: (health: PoolHealth) => PoolHealth,
): ReadModel {
	return {
		getHealth: () => source.getHealth(),
		listDeployments: () => source.listDeployments(),
		getPools: (deploymentId) => source.getPools(deploymentId),
		async getPool(poolId, deploymentId) {
			const record = await source.getPool(poolId, deploymentId);
			if (record === null || record.health === null) {
				return record;
			}
			return {
				...record,
				health: attachLag(record.health),
			};
		},
		async getPoolHealth(poolId, deploymentId) {
			const health = await source.getPoolHealth(poolId, deploymentId);
			return health === null ? null : attachLag(health);
		},
		getFeed: (poolId, view, order, deploymentId) =>
			source.getFeed(poolId, view, order, deploymentId),
		getClaim: (poolId, claimId, deploymentId) =>
			source.getClaim(poolId, claimId, deploymentId),
		listPoolRounds: (poolId, deploymentId) =>
			source.listPoolRounds(poolId, deploymentId),
		getRound: (poolId, roundId, deploymentId) =>
			source.getRound(poolId, roundId, deploymentId),
		getAppealChain: (poolId, chainId, deploymentId) =>
			source.getAppealChain(poolId, chainId, deploymentId),
		getCurator: (poolId, address, deploymentId) =>
			source.getCurator(poolId, address, deploymentId),
		getAuthor: (poolId, address, deploymentId) =>
			source.getAuthor(poolId, address, deploymentId),
		searchClaims: (query, filter) => source.searchClaims(query, filter),
		async listClaims(deploymentId, poolId) {
			return filterClaimsForScope(
				claims,
				defaultDeploymentId,
				deploymentId,
				poolId,
			);
		},
	};
}

export function createProjectionStore(
	options: ProjectionStoreOptions,
): ProjectionStore {
	if (options.deployments.length === 0) {
		throw new RangeError("ProjectionStore requires at least one deployment");
	}
	const indexerId = options.indexerId ?? "projection-indexer";
	const books = new Map<string, DeploymentLogBook>();
	const replayBooks = new Map<string, DeploymentLogBook>();
	const deploymentOrder: string[] = [];

	for (const config of options.deployments) {
		if (books.has(config.deploymentId)) {
			throw new Error(`Duplicate deploymentId: ${config.deploymentId}`);
		}
		books.set(config.deploymentId, createLogBook(config));
		deploymentOrder.push(config.deploymentId);
	}

	const defaultDeploymentId = deploymentOrder[0] as string;
	let followPaused = false;
	let lastError: string | null = null;
	let lastSyncedAt: string | null = null;
	let cachedDataset: InMemoryDataset | null = null;
	let cachedSource: ReadSource | null = null;

	function invalidateCache(): void {
		cachedDataset = null;
		cachedSource = null;
	}

	function publishServedLogs(): void {
		lastSyncedAt = new Date().toISOString();
		invalidateCache();
	}

	function requireBook(deploymentId: string): DeploymentLogBook {
		const book = books.get(deploymentId);
		if (book === undefined) {
			throw new Error(`Unknown deploymentId: ${deploymentId}`);
		}
		return book;
	}

	function computeOverallHeads(): {
		readonly headBlock: bigint;
		readonly chainHeadBlock: bigint;
		readonly lagBlocks: bigint;
	} {
		let headBlock = ZERO_BIGINT;
		let chainHeadBlock = ZERO_BIGINT;
		let lagBlocks = ZERO_BIGINT;
		for (const id of deploymentOrder) {
			const book = books.get(id);
			if (book === undefined) {
				continue;
			}
			if (book.headBlock > headBlock) {
				headBlock = book.headBlock;
			}
			const bookLag = computeHeadLag(book.headBlock, book.chainHeadBlock);
			if (bookLag.chainHeadBlock > chainHeadBlock) {
				chainHeadBlock = bookLag.chainHeadBlock;
			}
			if (bookLag.lagBlocks > lagBlocks) {
				lagBlocks = bookLag.lagBlocks;
			}
		}
		return { headBlock, chainHeadBlock, lagBlocks };
	}

	function attachDeploymentLag(health: PoolHealth): PoolHealth {
		const book = books.get(health.deploymentId);
		if (book === undefined) {
			return health;
		}
		const { chainHeadBlock, lagBlocks } = computeHeadLag(
			health.indexerHeadBlock,
			book.chainHeadBlock,
		);
		return {
			...health,
			chainHeadBlock,
			lagBlocks,
		};
	}

	function ensureCurrentMaterialized(): {
		readonly dataset: InMemoryDataset;
		readonly source: ReadSource;
	} {
		if (cachedDataset !== null && cachedSource !== null) {
			return { dataset: cachedDataset, source: cachedSource };
		}
		const perDeployment = deploymentOrder.map((id) => {
			const book = books.get(id) as DeploymentLogBook;
			return projectDeploymentEvents(
				book.config,
				Array.from(book.events.values()),
				{
					indexerId,
					asOfBlock: book.headBlock,
					asOfClock: book.blockClocks.get(book.headBlock) ?? {
						timestamp: ZERO_BIGINT,
						contractBlock: ZERO_BIGINT,
					},
				},
			);
		});
		const { headBlock } = computeOverallHeads();
		cachedDataset = mergeDatasets(indexerId, perDeployment, headBlock);
		cachedSource = createInMemoryReadSource(cachedDataset);
		return { dataset: cachedDataset, source: cachedSource };
	}

	return {
		recordLogs(deploymentId, events, headBlock, blockClocks, chainHeadBlock) {
			const servedBook = requireBook(deploymentId);
			const book = replayBooks.get(deploymentId) ?? servedBook;
			for (const event of events) {
				recordDeploymentLog(book.events, deploymentId, event);
			}
			for (const [block, clock] of blockClocks) {
				book.blockClocks.set(block, clock);
			}
			if (headBlock >= book.headBlock) {
				book.headBlock = headBlock;
			}
			advanceChainHead(book, chainHeadBlock ?? headBlock);
			if (book === servedBook) {
				publishServedLogs();
			}
		},

		recordChainHead(deploymentId, chainHeadBlock) {
			advanceChainHead(requireBook(deploymentId), chainHeadBlock);
			const replayBook = replayBooks.get(deploymentId);
			if (replayBook !== undefined) {
				advanceChainHead(replayBook, chainHeadBlock);
			}
		},

		recordSyncError(message) {
			lastError = message;
		},

		clearSyncError() {
			lastError = null;
		},

		beginReplay(deploymentId) {
			const { config } = requireBook(deploymentId);
			replayBooks.set(deploymentId, createLogBook(config));
		},

		completeReplay(deploymentId) {
			const replayed = replayBooks.get(deploymentId);
			if (replayed === undefined) {
				return;
			}
			replayBooks.delete(deploymentId);
			books.set(deploymentId, replayed);
			publishServedLogs();
		},

		isFollowPaused() {
			return followPaused;
		},

		getDeploymentHeadBlock(deploymentId) {
			return requireBook(deploymentId).headBlock;
		},

		async setFollowPaused(paused) {
			followPaused = paused;
			await options.onFollowPausedChanged?.(paused);
		},

		async getSnapshotAt(block) {
			const { headBlock } = computeOverallHeads();
			if (block > headBlock) {
				return null;
			}
			let earliestDeploymentBlock: bigint | null = null;
			for (const id of deploymentOrder) {
				const depBlock = BigInt(
					(books.get(id) as DeploymentLogBook).config.deploymentBlock,
				);
				if (
					earliestDeploymentBlock === null ||
					depBlock < earliestDeploymentBlock
				) {
					earliestDeploymentBlock = depBlock;
				}
			}
			if (earliestDeploymentBlock !== null && block < earliestDeploymentBlock) {
				return null;
			}
			const perDeployment: InMemoryDataset[] = [];
			for (const id of deploymentOrder) {
				const book = books.get(id) as DeploymentLogBook;
				if (block < BigInt(book.config.deploymentBlock)) {
					continue;
				}
				const clampedBlock = minBigInt(block, book.headBlock);
				const exactClock = await resolveExactBlockClock(
					book,
					clampedBlock,
					() => books.get(id) === book && !replayBooks.has(id),
					options.resolveBlockClock,
				);
				if (exactClock === null) {
					return null;
				}
				perDeployment.push(
					projectDeploymentEvents(
						book.config,
						Array.from(book.events.values()),
						{
							indexerId,
							asOfBlock: clampedBlock,
							asOfClock: exactClock,
						},
					),
				);
			}
			if (perDeployment.length === 0) {
				return null;
			}
			const snapshotDataset = mergeDatasets(indexerId, perDeployment, block);
			const snapshotSource = createInMemoryReadSource(snapshotDataset);
			return wrapReadSourceWithClaims(
				snapshotSource,
				snapshotDataset.claims,
				defaultDeploymentId,
				attachDeploymentLag,
			);
		},

		async listClaims(deploymentId, poolId) {
			const { dataset } = ensureCurrentMaterialized();
			return filterClaimsForScope(
				dataset.claims,
				defaultDeploymentId,
				deploymentId,
				poolId,
			);
		},

		async getHealth(): Promise<IndexerHealth> {
			const { dataset } = ensureCurrentMaterialized();
			const { headBlock, chainHeadBlock, lagBlocks } = computeOverallHeads();
			return {
				indexerId,
				apiVersion: API_VERSION,
				healthy: lastError === null,
				lastError,
				lastSyncedAt,
				headBlock,
				chainHeadBlock,
				lagBlocks,
				deployments: dataset.deployments,
				faults: {
					stopFollowing: followPaused,
					serveStaleBlocks: 0,
					failRequests: false,
				},
			};
		},

		async listDeployments() {
			return ensureCurrentMaterialized().source.listDeployments();
		},

		async getPools(deploymentId) {
			return ensureCurrentMaterialized().source.getPools(deploymentId);
		},

		async getPool(poolId, deploymentId) {
			const record = await ensureCurrentMaterialized().source.getPool(
				poolId,
				deploymentId,
			);
			if (record === null || record.health === null) {
				return record;
			}
			return {
				...record,
				health: attachDeploymentLag(record.health),
			};
		},

		async getPoolHealth(poolId, deploymentId) {
			const { source } = ensureCurrentMaterialized();
			const health = await source.getPoolHealth(poolId, deploymentId);
			if (health === null) {
				return null;
			}
			return attachDeploymentLag(health);
		},

		async getFeed(poolId, view, order, deploymentId) {
			return ensureCurrentMaterialized().source.getFeed(
				poolId,
				view,
				order,
				deploymentId,
			);
		},

		async getClaim(poolId, claimId, deploymentId) {
			return ensureCurrentMaterialized().source.getClaim(
				poolId,
				claimId,
				deploymentId,
			);
		},

		async listPoolRounds(poolId, deploymentId) {
			return ensureCurrentMaterialized().source.listPoolRounds(
				poolId,
				deploymentId,
			);
		},

		async getRound(poolId, roundId, deploymentId) {
			return ensureCurrentMaterialized().source.getRound(
				poolId,
				roundId,
				deploymentId,
			);
		},

		async getAppealChain(poolId, chainId, deploymentId) {
			return ensureCurrentMaterialized().source.getAppealChain(
				poolId,
				chainId,
				deploymentId,
			);
		},

		async getCurator(poolId, address, deploymentId) {
			return ensureCurrentMaterialized().source.getCurator(
				poolId,
				address,
				deploymentId,
			);
		},

		async getAuthor(poolId, address, deploymentId) {
			return ensureCurrentMaterialized().source.getAuthor(
				poolId,
				address,
				deploymentId,
			);
		},

		async searchClaims(query, filter) {
			return ensureCurrentMaterialized().source.searchClaims(query, filter);
		},
	};
}
