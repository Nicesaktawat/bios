import { parseEventLogs, type PublicClient } from "viem";
import { longevityTreasuryAbi, serviceEscrowAbi } from "./abi/index.ts";
import type { SupportedChainId } from "./client.ts";
import { getDeployment, isSimulatedCourt } from "./deployments.ts";

const abi = [...longevityTreasuryAbi, ...serviceEscrowAbi] as const;

/** Decoded treasury and escrow events, oldest first. Public chain data only. */
export async function readEvents(client: PublicClient, chainId: SupportedChainId, fromBlock: bigint, toBlock: bigint) {
  const d = getDeployment(chainId);
  const logs = await client.getLogs({ address: [d.treasury, d.escrow], fromBlock, toBlock });
  return parseEventLogs({ abi, logs });
}
export type ChainEvent = Awaited<ReturnType<typeof readEvents>>[number];

/** JSON-safe form: bigints become decimal strings. Show disputes as "simulated" when `simulatedCourt` is true. */
export function serializeEvent(e: ChainEvent, chainId: SupportedChainId) {
  return {
    id: `${e.blockNumber}-${e.logIndex}`,
    name: e.eventName,
    blockNumber: e.blockNumber!.toString(),
    txHash: e.transactionHash!,
    simulatedCourt: isSimulatedCourt(chainId),
    args: JSON.parse(JSON.stringify(e.args, (_, v) => (typeof v === "bigint" ? v.toString() : v))) as Record<string, unknown>,
  };
}
export type SerializedEvent = ReturnType<typeof serializeEvent>;
