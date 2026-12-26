// Member A approves what an assistant prepared through MCP. Stands in for the web page until the UI exists. Local chain only.
import { createChainClient, chains, waitForSuccess, type TxIntent } from "@plc/protocol/chain";
import { createWalletClient, http } from "viem";
import { chainId, isLocal, members, rpcUrl } from "./wallets.ts";

if (!isLocal) throw new Error("This helper signs with test keys, so it only runs on the local chain");
const AGENT = "http://127.0.0.1:4101";
const [account] = await members();
const wallet = createWalletClient({ account: account!, chain: chains[chainId], transport: http(rpcUrl) });
const client = createChainClient(chainId, rpcUrl);

const pending = await (await fetch(`${AGENT}/pending`)).json() as { id: number; intents: TxIntent[] }[];
if (!pending.length) console.log("Nothing is waiting for a signature");
for (const { id, intents } of pending) {
  console.log(intents.map((i) => `- ${i.summary}`).join("\n"));
  if (confirm("Sign?")) {
    for (const i of intents) {
      await waitForSuccess(client, await wallet.sendTransaction({ to: i.to, data: i.data, value: BigInt(i.value) }), i.summary);
    }
    console.log("Signed");
  } else console.log("Rejected");
  await fetch(`${AGENT}/pending/${id}`, { method: "DELETE" });
}
// Lab side of the demo: fixes the group price as soon as the group is full enough. Refused, and harmless, otherwise.
const closed = await fetch("http://127.0.0.1:4011/demo/offers/metabolic-basic/close", { method: "POST" });
if (closed.ok) console.log("The group is full. Lab 1 fixed the group price");
