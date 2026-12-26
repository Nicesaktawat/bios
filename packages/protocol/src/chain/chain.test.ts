import { afterAll, beforeAll, expect, test } from "bun:test";
import { erc20Abi, type Address } from "viem";
import { DISPUTE_REASONS, disputeEvidence, memberIntents, readEvents, saltedCommitment, serializeEvent, type Deployment, type Terms } from "./index.ts";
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
  const events = (await readEvents(j.client, 31337, BigInt(d.deployBlock), await j.client.getBlockNumber())).map((e) => serializeEvent(e, 31337));
  const count = (name: string) => events.filter((e) => e.name === name).length;
  expect(count("Committed")).toBe(8);
  expect(count("AgreementOpened")).toBe(4);
  expect(count("AgreementClosed")).toBe(4);
  expect(count("DisputeOpened")).toBe(3);
  expect(events.every((e) => e.simulatedCourt)).toBe(true);
  expect(JSON.parse(JSON.stringify(events))).toEqual(events);
}, 20_000);

async function skipTime(seconds: number) {
  await j.client.request({ method: "evm_increaseTime", params: [seconds] } as never);
  await j.client.request({ method: "evm_mine" } as never);
}

test("a silent member cannot block payment: the lab finalizes after the review window", async () => {
  const offerId = await j.createOffer(1);
  const commitmentId = await j.commit(localAccounts.members[0]!, offerId);
  await j.labDo.closeOffer(offerId);
  const { terms } = await j.deliver(commitmentId, 1_500000n);
  await expect(j.labDo.finalize(terms.agreementId)).rejects.toThrow("TooEarly");
  await skipTime(terms.reviewWindow + 1);
  await j.labDo.finalize(terms.agreementId);
  expect((await j.reads.agreement(terms.agreementId)).status).toBe("Settled");
}, 30_000);

test("a member can close an abandoned offer and get the reservation back", async () => {
  const member = localAccounts.members[0]!;
  const offerId = await j.createOffer(5);
  const commitmentId = await j.commit(member, offerId);
  const before = await j.reads.balances(alice);
  await skipTime(3601);
  await j.send(member, j.intents.closeOffer(offerId));
  await j.send(member, j.intents.releaseCommitment(commitmentId));
  expect((await j.reads.offer(offerId)).status).toBe("Failed");
  expect(await j.reads.balances(alice)).toEqual({ available: before.available + 1_500000n, reserved: before.reserved - 1_500000n });
}, 30_000);

test("both sides can agree on a partial refund, even during a dispute", async () => {
  const labBefore = await usdcOf(localAccounts.lab.address);
  const { available } = await j.reads.balances(alice);
  const { agreementId, disputeId } = await j.disputed();
  expect(await j.reads.settlementProposal(agreementId)).toBeNull();
  await j.labDo.proposeSettlement(agreementId, 500000n);
  expect(await j.reads.settlementProposal(agreementId)).toEqual({ by: localAccounts.lab.address, toMember: 500000n });
  const intent = j.intents.acceptSettlement(agreementId, 500000n, 1_500000n);
  expect(intent.summary).toContain("0.5 test USDC comes back to your balance and 1 test USDC goes to the lab");
  await j.send(localAccounts.members[0]!, intent);
  await j.simulateRuling(disputeId, 1); // too late to change anything
  expect((await j.reads.agreement(agreementId)).status).toBe("SplitSettlement");
  expect((await usdcOf(localAccounts.lab.address)) - labBefore).toBe(950000n);
  expect((await j.reads.balances(alice)).available).toBe((available > 1_500000n ? available - 1_500000n : 0n) + 500000n);
}, 30_000);

test("scripted members can repeat the normal journey without new money", async () => {
  await j.normal();
  const scripted = localAccounts.members.slice(1);
  const wallets = () => Promise.all(scripted.map((m) => usdcOf(m.address)));
  const before = await wallets();
  await skipTime(901);
  await j.normal();
  expect(await wallets()).toEqual(before);
}, 60_000);

test("open and dispute summaries tell the member what they agree to", () => {
  const hex = `0x${"11".repeat(32)}` as const;
  const terms: Terms = {
    agreementId: hex, member: alice, provider: localAccounts.lab.address, commitmentId: 1n, price: 1_300000n, feeBps: 500,
    quoteExpiry: 4_000_000_000n, cancelBy: 4_000_000_000n, deliverBy: 4_000_086_400n, reviewWindow: 5400, termsCommitment: hex,
  };
  const { summary } = memberIntents(31337).open(terms, "0x");
  for (const part of ["1.3 test USDC", "5% platform fee", "until 2096-10-02 07:06 UTC", "by 2096-10-03 07:06 UTC", "90 minutes to dispute", "simulated court"]) {
    expect(summary).toContain(part);
  }
  expect(memberIntents(31337).open({ ...terms, cancelBy: 0n }, "0x").summary).toContain("You cannot cancel");
  const evidence = { agreementId: hex, reason: DISPUTE_REASONS[0], deliverBy: 1n, evidenceCommitment: hex };
  expect(memberIntents(31337).dispute(evidence, 1n).summary).toContain("simulated court");
});

test("member intents are JSON-safe and unsigned", () => {
  const intent = memberIntents(31337).commit(1n, 1_500000n, 4_000_000_000n);
  expect(JSON.parse(JSON.stringify(intent))).toEqual(intent);
  expect(Object.keys(intent).sort()).toEqual(["chainId", "data", "summary", "to", "value"]);
  expect(intent.summary).toContain("1.5 test USDC");
  expect(intent.summary).toContain("until 2096-10-02 07:06 UTC");
  expect(memberIntents(31337).commit(1n, 1_500000n, 0n).summary).toContain("You cannot withdraw this commitment");
});

test("public dispute evidence cannot carry free text", () => {
  const hex = saltedCommitment(`0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`);
  const ok = { agreementId: hex, reason: DISPUTE_REASONS[0], deliverBy: 1n, evidenceCommitment: hex };
  expect(Object.keys(JSON.parse(disputeEvidence(ok)))).toEqual(["name", "description"]);
  expect(disputeEvidence({ ...ok, tests: { ordered: 5, delivered: 4 } })).toContain("Tests ordered: 5");
  for (const tests of [{ ordered: 5, delivered: 6 }, { ordered: 5, delivered: "LDL 160" as never }]) expect(() => disputeEvidence({ ...ok, tests })).toThrow();
  expect(() => disputeEvidence({ ...ok, reason: "HbA1c was 7.1" as never })).toThrow();
  expect(() => disputeEvidence({ ...ok, agreementId: "glucose 130" as never })).toThrow();
  expect(() => disputeEvidence({ ...ok, deliverBy: "my report" as never })).toThrow();
});
