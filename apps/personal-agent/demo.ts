// Members A, B and C against `bun run agents:local`. Shows the UI which calls to make, in order.
//   bun run agents:demo         the whole journey
//   bun run agents:demo setup   stops when only A is missing from the group, so A can join through MCP
// Restart agents:local before each run. A finished run adds results to each timeline, which changes the next plan.
import { chainReads, chains, createChainClient, memberIntents, waitForSuccess, type TxIntent } from "@plc/protocol/chain";
import { AgentDelegation, toJson } from "@plc/protocol/messages";
import { createWalletClient, http, type Account } from "viem";
import { chainId, isLocal, members, rpcUrl } from "./wallets.ts";

const setupOnly = process.argv[2] === "setup";
const LAB_DEMO = "http://127.0.0.1:4011";
const client = createChainClient(chainId, rpcUrl);
const wallets = await members();

/** Public RPC nodes can be a few seconds behind the last transaction, so testnet calls get more than one try. */
async function retry<T>(run: () => Promise<T>): Promise<T> {
  for (let left = isLocal ? 0 : 6; ; left--) {
    try {
      return await run();
    } catch (error) {
      if (left <= 0) throw error;
      await Bun.sleep(2000);
    }
  }
}

const call = (url: string, body?: unknown): Promise<any> => retry(() => callOnce(url, body));
async function callOnce(url: string, body?: unknown): Promise<any> {
  const res = await fetch(url, body === undefined ? {} : { method: "POST", body: typeof body === "string" ? body : toJson(body) });
  const json = await res.json() as any;
  if (!res.ok) throw new Error(`${url}: ${json.error}`);
  return json;
}

/** Stands in for the member's browser wallet. */
async function send(member: Account, intent: TxIntent) {
  const wallet = createWalletClient({ account: member, chain: chains[chainId], transport: http(rpcUrl) });
  const tx = { to: intent.to, data: intent.data, value: BigInt(intent.value) };
  const gas = await retry(() => client.estimateGas({ account: member, ...tx }));
  const hash = await wallet.sendTransaction({ ...tx, gas: gas * 13n / 10n });
  await waitForSuccess(client, hash, intent.summary);
  if (!isLocal) console.log(`      https://sepolia.arbiscan.io/tx/${hash}`);
}

const people = [
  { name: "A", port: 4101, style: "quick", csv: await Bun.file(`${import.meta.dir}/data-sample.csv`).text() },
  { name: "B", port: 4102, style: "balanced", csv: "date,marker,value,unit\n2026-02-10,glucose_fasting,91,mg/dL\n2026-02-10,hba1c,5.3,%" },
  { name: "C", port: 4103, style: "firm", csv: "date,marker,value,unit\n2026-12-01,glucose_fasting,93,mg/dL" },
].map((p, i) => {
  const member = wallets[i]!;
  const agent = `http://127.0.0.1:${p.port}`;
  const say = (...text: unknown[]) => console.log(`[${p.name}]`, ...text);
  const sign = async ({ intents }: { intents: TxIntent[] }) => {
    for (const intent of intents) {
      say("signs:", intent.summary);
      await send(member, intent);
    }
  };
  return { ...p, member, agent, say, sign, choice: { labId: "", serviceId: "" } };
});

const offerId = BigInt((await call(`${LAB_DEMO}/demo/offers/metabolic-basic/new`, "")).offerId);
const intents = memberIntents(chainId);
const reads = chainReads(client, chainId);
const { uncommitBy } = (await retry(async () => {
  const offer = await reads.offer(offerId);
  if (offer.status !== "Open") throw new Error("The new offer is not visible yet");
  return offer;
})).input;
for (const member of wallets.slice(3)) {
  for (const i of [intents.approveDeposit(1_500_000n), intents.deposit(1_500_000n), intents.commit(offerId, 1_500_000n, uncommitBy)]) await send(member, i);
}
console.log("Lab 1 already has 2 scripted members (wallets without an agent, not real users)\n");

for (const p of people) {
  const { delegation, typedData } = await call(`${p.agent}/delegation/${p.member.address}`);
  const delegationSignature = await p.member.signTypedData({ ...typedData, message: AgentDelegation.parse(delegation) });
  await call(`${p.agent}/passport`, { goal: "metabolic_health", maxPrice: "1500000", style: p.style, delegation, delegationSignature });
  await call(`${p.agent}/records/csv`, p.csv);
  p.say("private plan:", (await call(`${p.agent}/plan`)).actions.map((a: any) => a.reason).join("; "));
  await p.sign(await call(`${p.agent}/membership`, { amount: "1500000" }));
  const { suggestion, offers, unavailableLabs } = await call(`${p.agent}/offers`);
  if (!suggestion) throw new Error(`${p.name} got no suggestion. ${offers.length} offers, no answer from: ${unavailableLabs.join(", ") || "none"}`);
  p.say(`asked 3 labs, picked ${suggestion.labId}:`, suggestion.why);
  if (setupOnly && p.name === "A") continue;
  p.choice = { labId: suggestion.labId, serviceId: suggestion.serviceId };
  await p.sign(await call(`${p.agent}/commitments`, p.choice));
}
if (setupOnly) {
  console.log("\nReady: 4 of 5 joined. A can now use MCP, and sign with `bun run agents:sign`.");
  process.exit(0);
}
console.log("\nGroup price:", (await call(`${LAB_DEMO}/demo/offers/metabolic-basic/close`, "")).groupPrice, "\n");

// C's report comes back with an ordered item missing.
for (const p of people) {
  const agreement = await call(`${p.agent}/agreements`, p.choice);
  p.say(`negotiated (${p.style}):`, agreement.rounds.map((r: any) => r.counter ? `${r.bid} -> ${r.counter}` : `${r.bid} agreed`).join(", "));
  await p.sign(agreement);
  const url = `${p.agent}/agreements/${agreement.terms.agreementId}`;
  p.say("ticket:", (await call(`${url}/book`, "")).ticket);
  const booking = (await call(`${LAB_DEMO}/demo/bookings`)).find((b: any) => b.agreementId === agreement.terms.agreementId);
  await call(`${LAB_DEMO}/demo/bookings/${booking.id}/start`, "");
  await call(`${LAB_DEMO}/demo/bookings/${booking.id}/${p.name === "C" ? "fail" : "complete"}`, "");
  const report = await call(`${url}/report`, "");
  p.say(report.complete ? "report verified, complete" : `report is missing: ${report.missing.join(", ")}`);
  await p.sign(await call(`${url}/${report.complete ? "accept" : "dispute"}`, report.complete ? "" : { reason: "incomplete" }));
  const { status, simulatedCourt } = await call(url);
  p.say("status:", status, status === "Disputed" && simulatedCourt ? "(simulated court)" : "", "balance:", toJson(await reads.balances(p.member.address)), "\n");
}
