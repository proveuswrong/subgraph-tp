import { type BlockClock, readBlockClock } from "@truth-post/sdk";
import type { PublicClient } from "viem";

export type BlockClockResolver = ((
	deploymentId: string,
	blockNumber: bigint,
) => Promise<BlockClock | null>) & {
	clear?: () => void;
};

export function createRpcBlockClockResolver(
	client: Pick<PublicClient, "getBlock">,
): BlockClockResolver {
	const cache = new Map<bigint, BlockClock>();
	const resolve: BlockClockResolver = async (_deploymentId, blockNumber) => {
		const cached = cache.get(blockNumber);
		if (cached !== undefined) {
			return cached;
		}
		try {
			const clock = await readBlockClock(client, blockNumber);
			cache.set(blockNumber, clock);
			return clock;
		} catch {
			return null;
		}
	};
	resolve.clear = () => {
		cache.clear();
	};
	return resolve;
}
