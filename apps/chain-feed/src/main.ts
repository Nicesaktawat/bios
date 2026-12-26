import { LOCAL_CHAIN_ID, chains, type SupportedChainId } from "@plc/protocol/chain";
import { createFeed } from "./feed.ts";

const chainId = Number(process.env.CHAIN_ID ?? LOCAL_CHAIN_ID);
if (!(chainId in chains)) throw new Error(`Unsupported CHAIN_ID ${chainId}`);
const rpcUrl = process.env.RPC_URL ?? (chainId === LOCAL_CHAIN_ID ? "http://127.0.0.1:8545" : undefined);
const port = Number(process.env.PORT ?? 8787);

const { app } = createFeed({ chainId: chainId as SupportedChainId, rpcUrl });
console.log(`chain-feed on http://localhost:${port}/events/stream (chain ${chainId})`);
export default { port, fetch: app.fetch };
