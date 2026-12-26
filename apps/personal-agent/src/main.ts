// One member's agent, on that member's machine. Env: LABS (JSON), PORT, DB_PATH, CHAIN_ID, RPC_URL, UI_ORIGIN.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createChainClient, chains, type SupportedChainId } from "@plc/protocol/chain";
import { zAddress } from "@plc/protocol/messages";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { createPersonalAgent } from "./app.ts";

const { LABS, PORT = "4101", DB_PATH = "data/member.sqlite", CHAIN_ID = "31337", RPC_URL, UI_ORIGIN = "http://localhost:5173" } = process.env;
const labs = z.array(z.object({ id: z.string(), url: z.url(), provider: zAddress })).min(1).parse(JSON.parse(LABS ?? "[]"));
const chainId = Number(CHAIN_ID) as SupportedChainId;
if (!chains[chainId]) throw new Error("Unsupported CHAIN_ID");

/** The agent's own key. It has no on-chain rights, and it stays next to the member's data. */
async function agentKey(): Promise<Hex> {
  if (DB_PATH === ":memory:") return generatePrivateKey();
  const path = `${DB_PATH}.key`;
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) writeFileSync(path, generatePrivateKey(), { mode: 0o600 }); // Bun.write ignores the mode
  return (await Bun.file(path).text()) as Hex;
}

const { app } = createPersonalAgent({
  client: createChainClient(chainId, RPC_URL), chainId, agent: privateKeyToAccount(await agentKey()), labs, dbPath: DB_PATH, uiOrigins: [UI_ORIGIN],
});
if (DB_PATH !== ":memory:") chmodSync(DB_PATH, 0o600);
Bun.serve({ hostname: "127.0.0.1", port: Number(PORT), fetch: app.fetch });
console.log(`personal agent on http://127.0.0.1:${PORT}`);
