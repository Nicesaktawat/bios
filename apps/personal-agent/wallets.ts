// Demo wallets for dev.ts and demo.ts. Local: Anvil's public accounts. Testnet: throwaway keys from .env.testnet.
import { chains, LOCAL_CHAIN_ID, type SupportedChainId } from "@plc/protocol/chain";
import { localAccounts } from "@plc/protocol/chain/local";
import { nonceManager, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const chainId = Number(process.env.CHAIN_ID ?? LOCAL_CHAIN_ID) as SupportedChainId;
if (!chains[chainId]) throw new Error("Unsupported CHAIN_ID");
export const isLocal = chainId === LOCAL_CHAIN_ID;
export const rpcUrl = isLocal ? "http://127.0.0.1:8545" : process.env.ARBITRUM_SEPOLIA_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc";

async function testnetKeys() {
  const file = Bun.file(new URL("../../.env.testnet", import.meta.url));
  if (!await file.exists()) throw new Error("Run `bun run chain:testnet wallets` first");
  return Object.fromEntries((await file.text()).split("\n").filter((l) => /^\w+=0x/.test(l)).map((l) => l.split("=") as [string, Hex]));
}
export async function testnetKey(name: string) {
  const key = (await testnetKeys())[name];
  if (!key) throw new Error(`${name} is missing in .env.testnet`);
  return key;
}

/** Five members: A, B and C have an agent, the last two are scripted. */
export const members = async () => isLocal ? localAccounts.members
  : Promise.all([1, 2, 3, 4, 5].map(async (n) => privateKeyToAccount(await testnetKey(`MEMBER_${n}_KEY`), { nonceManager })));
