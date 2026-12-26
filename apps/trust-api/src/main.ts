// Env: CHAIN_ID (421614 = Arbitrum Sepolia, the default; 31337 = local), RPC_URL, PORT.
import { chains, TESTNET_CHAIN_ID, type SupportedChainId } from "@plc/protocol/chain";
import { createTrustApi } from "./app.ts";

const { CHAIN_ID = String(TESTNET_CHAIN_ID), RPC_URL, PORT = "4300" } = process.env;
const chainId = Number(CHAIN_ID) as SupportedChainId;
if (!chains[chainId]) throw new Error("Unsupported CHAIN_ID");
const { app } = createTrustApi({ chainId, rpcUrl: RPC_URL });
Bun.serve({ hostname: "127.0.0.1", port: Number(PORT), idleTimeout: 60, fetch: app.fetch });
console.log(`trust API for ${chains[chainId].name} on http://127.0.0.1:${PORT}`);
