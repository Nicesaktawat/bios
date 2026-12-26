import { parseEventLogs, type PublicClient } from "viem";
import { longevityTreasuryAbi, serviceEscrowAbi } from "./abi/index.ts";
import { getDeployment } from "./deployments.ts";

const abi = [...longevityTreasuryAbi, ...serviceEscrowAbi] as const;

/** Decoded treasury and escrow events, oldest first. Public chain data only. */
export async function readEvents(client: PublicClient, chainId: number, fromBlock: bigint, toBlock: bigint) {
  const d = getDeployment(chainId);
  const logs = await client.getLogs({ address: [d.treasury, d.escrow], fromBlock, toBlock });
  return parseEventLogs({ abi, logs });
}
export type ChainEvent = Awaited<ReturnType<typeof readEvents>>[number];

/** JSON-safe form: bigints become decimal strings. */
export function serializeEvent(e: ChainEvent) {
  return {
    id: `${e.blockNumber}-${e.logIndex}`,
    name: e.eventName,
    blockNumber: e.blockNumber!.toString(),
    txHash: e.transactionHash!,
    args: JSON.parse(JSON.stringify(e.args, (_, v) => (typeof v === "bigint" ? v.toString() : v))) as Record<string, unknown>,
  };
}
export type SerializedEvent = ReturnType<typeof serializeEvent>;
