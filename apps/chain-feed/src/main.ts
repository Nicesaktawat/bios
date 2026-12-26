import { chains, type SupportedChainId } from "@plc/protocol/chain";
import { createFeed } from "./feed.ts";

const chainId = Number(process.env.CHAIN_ID ?? 31337);
if (!(chainId in chains)) throw new Error(`Unsupported CHAIN_ID ${chainId}`);
const rpcUrl = process.env.RPC_URL ?? (chainId === 31337 ? "http://127.0.0.1:8545" : undefined);
const port = Number(process.env.PORT ?? 8787);

const { app } = createFeed({ chainId: chainId as SupportedChainId, rpcUrl });
console.log(`chain-feed on http://localhost:${port}/events/stream (chain ${chainId})`);
export default { port, fetch: app.fetch };
