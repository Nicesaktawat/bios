// One lab. Env: LAB_KEY, LAB_ID, PORT, DEMO_PORT, DB_PATH, CHAIN_ID, RPC_URL, HOST, UI_ORIGIN.
import { chains, createChainClient, type SupportedChainId } from "@plc/protocol/chain";
import { createWalletClient, http, nonceManager, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createLab } from "./app.ts";
import { demoLabs } from "./catalog.ts";

const { LAB_KEY, LAB_ID = "lab-1", PORT = "4001", DEMO_PORT = "4011", DB_PATH = ":memory:", CHAIN_ID = "31337", RPC_URL, HOST = "127.0.0.1", UI_ORIGIN = "http://localhost:5173" } = process.env;
if (!/^0x[0-9a-fA-F]{64}$/.test(LAB_KEY ?? "")) throw new Error("LAB_KEY is missing or malformed");
const chainId = Number(CHAIN_ID) as SupportedChainId;
if (!chains[chainId]) throw new Error("Unsupported CHAIN_ID");
const demo = demoLabs(Math.floor(Date.now() / 1000)).find((l) => l.id === LAB_ID);
if (!demo) throw new Error("Unknown LAB_ID");

const lab = await createLab({
  name: demo.name, services: demo.services, dbPath: DB_PATH, uiOrigins: [UI_ORIGIN],
  client: createChainClient(chainId, RPC_URL),
  signer: createWalletClient({ account: privateKeyToAccount(LAB_KEY as Hex, { nonceManager }), chain: chains[chainId], transport: http(RPC_URL) }),
});
Bun.serve({ hostname: HOST, port: Number(PORT), fetch: lab.app.fetch });
Bun.serve({ hostname: "127.0.0.1", port: Number(DEMO_PORT), fetch: lab.demo.fetch });
console.log(`${LAB_ID} on ${PORT}, demo controls on ${DEMO_PORT}`);
