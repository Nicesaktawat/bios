import { afterAll, beforeAll, expect, test } from "bun:test";
import { erc20Abi, type Address } from "viem";
import { DISPUTE_REASONS, disputeEvidence, memberIntents, readEvents, saltedCommitment, serializeEvent, type Deployment } from "./index.ts";
import { journey } from "./scripts/journey.ts";
import { localAccounts, startLocalChain } from "./scripts/local-chain.ts";

let chain: Awaited<ReturnType<typeof startLocalChain>>;
let j: ReturnType<typeof journey>;
let d: Deployment;
const alice = localAccounts.members[0]!.address;
const usdcOf = (who: Address) => j.client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [who] });

beforeAll(async () => {
  chain = await startLocalChain(18545 + Math.floor(Math.random() * 1000));
  d = chain.deployment;
  j = journey({ chainId: 31337, rpcUrl: chain.rpcUrl, lab: localAccounts.lab, members: localAccounts.members, log: () => {} });
}, 60_000);
afterAll(() => chain?.stop());

test("normal journey pays 1.235 to the lab, 0.065 to the platform, and returns 0.20", async () => {
  const { agreementId, groupPrice } = await j.normal();
  expect(groupPrice).toBe(1_300000n);
  expect((await j.reads.agreement(agreementId)).status).toBe("Settled");
  expect(await usdcOf(localAccounts.lab.address)).toBe(1_235000n);
  expect(await usdcOf(localAccounts.platform.address)).toBe(65000n);
  expect(await j.reads.balances(alice)).toEqual({ available: 200000n, reserved: 0n });
}, 60_000);

test("disputed journey: refund, pay the lab, and split", async () => {
  const labBefore = await usdcOf(localAccounts.lab.address);
  for (const [ruling, status] of [[1, "Refunded"], [2, "Settled"], [3, "SplitSettlement"]] as const) {
    const { agreementId, disputeId } = await j.disputed();
    expect((await j.reads.agreement(agreementId)).status).toBe("Disputed");
    await j.simulateRuling(disputeId, ruling);
    expect((await j.reads.agreement(agreementId)).status).toBe(status);
  }
  // Paid in full once and half once, each minus 5%.
  expect((await usdcOf(localAccounts.lab.address)) - labBefore).toBe(1_425000n + 712500n);
}, 60_000);

test("events decode, serialize and tell the whole story", async () => {
  const events = (await readEvents(j.client, 31337, BigInt(d.deployBlock), await j.client.getBlockNumber())).map(serializeEvent);
  const count = (name: string) => events.filter((e) => e.name === name).length;
  expect(count("Committed")).toBe(8);
  expect(count("AgreementOpened")).toBe(4);
  expect(count("AgreementClosed")).toBe(4);
  expect(count("DisputeOpened")).toBe(3);
  expect(JSON.parse(JSON.stringify(events))).toEqual(events);
}, 20_000);

test("member intents are JSON-safe and unsigned", () => {
  const intent = memberIntents(31337).commit(1n, 1_500000n);
  expect(JSON.parse(JSON.stringify(intent))).toEqual(intent);
  expect(Object.keys(intent).sort()).toEqual(["chainId", "data", "summary", "to", "value"]);
  expect(intent.summary).toContain("1.5 test USDC");
});

test("public dispute evidence cannot carry free text", () => {
  const hex = saltedCommitment(`0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`);
  const ok = { agreementId: hex, reason: DISPUTE_REASONS[0], deliverBy: 1n, evidenceCommitment: hex };
  expect(Object.keys(JSON.parse(disputeEvidence(ok)))).toEqual(["name", "description"]);
  expect(() => disputeEvidence({ ...ok, reason: "HbA1c was 7.1" as never })).toThrow();
  expect(() => disputeEvidence({ ...ok, agreementId: "glucose 130" as never })).toThrow();
  expect(() => disputeEvidence({ ...ok, deliverBy: "my report" as never })).toThrow();
});
