// Arbitrum Sepolia demo wallets and journeys. Test money only.
//   bun packages/protocol/src/chain/scripts/testnet.ts wallets    create throwaway demo wallets (once)
//   bun packages/protocol/src/chain/scripts/testnet.ts normal     run the normal journey
//   bun packages/protocol/src/chain/scripts/testnet.ts disputed   open one real Kleros dispute
import { writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { TESTNET_CHAIN_ID } from "../index.ts";
import { journey } from "./journey.ts";

const root = new URL("../../../../../", import.meta.url);
const keysFile = Bun.file(new URL(".env.testnet", root));
const command = process.argv[2];

if (command === "wallets") {
  if (await keysFile.exists()) throw new Error(".env.testnet already exists. Its wallets may hold funds, so it is not replaced.");
  const names = ["LAB_KEY", "MEMBER_1_KEY", "MEMBER_2_KEY", "MEMBER_3_KEY", "MEMBER_4_KEY", "MEMBER_5_KEY", "LAB_2_KEY", "LAB_3_KEY"];
  const keys = names.map(() => generatePrivateKey());
  // Bun.write ignores the mode and would leave the keys readable by other users.
  writeFileSync(new URL(".env.testnet", root), "# Throwaway testnet keys. Never send real money here.\n" + names.map((n, i) => `${n}=${keys[i]}\n`).join(""), { mode: 0o600 });
  const [lab, ...rest] = keys.map((k) => privateKeyToAccount(k).address);
  const [members, otherLabs] = [rest.slice(0, 5), rest.slice(5)];
  await Bun.write(new URL("contracts/deployments/testnet-wallets.json", root), JSON.stringify({ lab, members, otherLabs }, null, 2) + "\n");
  console.log("Keys saved to .env.testnet (not in git). Addresses:", { lab, members, otherLabs });
} else if (command === "normal" || command === "disputed") {
  const env = Object.fromEntries((await keysFile.text()).split("\n").filter((l) => /^\w+=/.test(l)).map((l) => l.split("=") as [string, string]));
  const account = (name: string) => privateKeyToAccount(env[name] as Hex);
  const j = journey({
    chainId: TESTNET_CHAIN_ID,
    rpcUrl: process.env.ARBITRUM_SEPOLIA_RPC_URL,
    lab: account("LAB_KEY"),
    members: [1, 2, 3, 4, 5].map((i) => account(`MEMBER_${i}_KEY`)),
  });
  const { agreementId } = await j[command]();
  console.log(`  ${(await j.reads.agreement(agreementId)).status}`);
} else {
  console.error("Usage: testnet.ts wallets | normal | disputed");
  process.exit(1);
}
