import { afterAll, beforeAll, expect, test } from "bun:test";
import { LOCAL_CHAIN_ID } from "@plc/protocol/chain";
import { createTrust, passUrl, sealReport } from "../src/index.ts";
import { localWorld } from "./world.ts";

let w: Awaited<ReturnType<typeof localWorld>>;
let trust: ReturnType<typeof createTrust>;
let skew = 0;

beforeAll(async () => {
  w = await localWorld(24000 + Math.floor(Math.random() * 1000));
  trust = createTrust({ chainId: LOCAL_CHAIN_ID, rpcUrl: w.chain.rpcUrl, now: () => Math.floor(Date.now() / 1000) + skew });
}, 60_000);
afterAll(() => w?.chain.stop());

async function pay() {
  const ticket = await w.ticket();
  await w.send(w.member, await trust.prepareOpen(ticket));
  return { ticket, id: ticket.terms.agreementId };
}
async function deliver(id: `0x${string}`, items: string[]) {
  const { evidenceCommitment } = sealReport({ agreementId: id, collectedAt: "2026-12-26", synthetic: true, results: items.map((item) => ({ item, value: 90, unit: "x" })) });
  await w.labDo.start(id);
  await w.labDo.submitEvidence(id, evidenceCommitment);
}

test("normal booking: pay, scan, deliver, accept", async () => {
  const { ticket, id } = await pay();
  expect(await trust.getAgreement(id)).toMatchObject({ status: "Funded", price: 1_180_000n, actions: ["cancel"], dispute: null });
  expect((await trust.checkPass(passUrl("https://bios.test/pass", ticket), w.lab.address)).valid).toBe(true);
  await expect(trust.prepareAction(id, { action: "accept" })).rejects.toThrow("Not possible now");
  await deliver(id, ["glucose_fasting", "hba1c"]);
  expect((await trust.getAgreement(id)).actions).toEqual(["accept", "dispute"]);
  await w.send(w.member, (await trust.prepareAction(id, { action: "accept" })).transaction);
  expect(await trust.getAgreement(id)).toMatchObject({ status: "Settled", actions: [] });
}, 30_000);

test("disputed booking: the ruling moves the money and shows in the lab's record", async () => {
  const { id } = await pay();
  await deliver(id, ["glucose_fasting"]);
  const before = await w.reads.balances(w.member.address);
  const { transaction, publicEvidence } = await trust.prepareAction(id, { action: "dispute", reason: "incomplete" });
  expect(publicEvidence!.description).toContain("Reason code: incomplete");
  await w.send(w.member, transaction);
  const open = await trust.getAgreement(id);
  expect(open).toMatchObject({ status: "Disputed", dispute: { simulatedCourt: true, url: null } });
  const lab = w.lab.address.toLowerCase();
  expect(await trust.getLabRecord(lab)).toMatchObject({ openDisputes: 1, refundedAfterDispute: 0 });
  await w.simulateRuling(open.disputeId, 1);
  expect((await trust.getAgreement(id)).status).toBe("Refunded");
  expect((await w.reads.balances(w.member.address)).available - before.available).toBe(1_180_000n);
  expect(await trust.getLabRecord(lab)).toMatchObject({ bookings: 2, paid: 1, disputes: 1, openDisputes: 0, refundedAfterDispute: 1 });
}, 30_000);

test("cancel is offered early, a refund only after the lab missed the deadline", async () => {
  const { id } = await pay();
  await expect(trust.prepareAction(id, { action: "refund" })).rejects.toThrow("Possible: cancel");
  await w.client.request({ method: "evm_increaseTime", params: [90_000] } as never);
  await w.client.request({ method: "evm_mine", params: [] } as never);
  skew = 90_000; // the local chain's clock runs a little ahead of ours
  expect((await trust.getAgreement(id)).actions).toEqual(["refund"]);
  await w.send(w.member, (await trust.prepareAction(id, { action: "refund" })).transaction);
  expect((await trust.getAgreement(id)).status).toBe("Refunded");
}, 30_000);

test("a bad ticket is refused before anyone pays gas", async () => {
  const ticket = await w.ticket();
  await expect(trust.prepareOpen({ ...ticket, terms: { ...ticket.terms, price: 1n } })).rejects.toThrow("signature does not match");
  await expect(trust.prepareOpen({ ...ticket, details: { ...ticket.details, items: ["hba1c"] } })).rejects.toThrow("details were changed");
  const terms = { ...ticket.terms, price: 9_000_000n };
  await expect(trust.prepareOpen({ ...ticket, terms, labSignature: await w.labDo.signTerms(terms) })).rejects.toThrow("PriceAboveGroupPrice");
  await expect(trust.getAgreement(ticket.terms.agreementId)).rejects.toThrow("No such agreement");
  await expect(trust.getLabRecord("lab-1")).rejects.toThrow("Not an address");
}, 30_000);
