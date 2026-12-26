import { createPublicClient, http, type Hex, type PublicClient } from "viem";
import { arbitrumSepolia, foundry } from "viem/chains";

export const chains = { [foundry.id]: foundry, [arbitrumSepolia.id]: arbitrumSepolia } as const;
export type SupportedChainId = keyof typeof chains;
export const LOCAL_CHAIN_ID = foundry.id;
export const TESTNET_CHAIN_ID = arbitrumSepolia.id;

export function createChainClient(chainId: SupportedChainId, rpcUrl?: string): PublicClient {
  // viem caches the block number for seconds by default, which hides the newest events.
  return createPublicClient({ chain: chains[chainId], transport: http(rpcUrl), cacheTime: 0 }) as PublicClient;
}

/** Waits until the transaction is mined and throws if it reverted. */
export async function waitForSuccess(client: PublicClient, hash: Hex, what: string = hash) {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Transaction reverted: ${what}`);
  return receipt;
}
