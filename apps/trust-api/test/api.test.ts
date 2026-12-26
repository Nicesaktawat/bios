import { afterAll, beforeAll, expect, test } from "bun:test";
import { LOCAL_CHAIN_ID } from "@plc/protocol/chain";
import { sealReport, type Ticket } from "@plc/trust";
import { localWorld } from "../../../packages/trust/test/world.ts";
import { createTrustApi } from "../src/app.ts";

type Json = any;
let w: Awaited<ReturnType<typeof localWorld>>;
let api: ReturnType<typeof createTrustApi>["app"];
let skew = 0;
const got: string[] = [];

beforeAll(async () => {
  w = await localWorld(24000 + Math.floor(Math.random() * 1000));
  api = createTrustApi({ chainId: LOCAL_CHAIN_ID, rpcUrl: w.chain.rpcUrl, now: () => Math.floor(Date.now() / 1000) + skew }).app;
}, 60_000);
afterAll(() => w?.chain.stop());

const json = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));
async function call(path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  if (body) got.push(json(body));
  const res = await api.request(path, body === undefined ? {} : { method: "POST", body: json(body) });
  return { status: res.status, body: await res.json() };
}
const signed = ({ terms, labSignature }: Ticket) => ({ terms, labSignature });
/** Pays a ticket through the API. The member's wallet signs. */
async function pay() {
  const ticket = await w.ticket();
  const { status, body } = await call("/agreements", signed(ticket));
  expect(status).toBe(200);
  await w.send(w.member, body.transaction);
  return { ticket, path: `/agreements/${ticket.terms.agreementId}`, id: ticket.terms.agreementId };
}
async function deliver(id: `0x${string}`, items: string[]) {
  const { evidenceCommitment } = sealReport({ agreementId: id, collectedAt: "2026-12-26", synthetic: true, results: items.map((item) => ({ item, value: 90, unit: "x" })) });
  await w.labDo.start(id);
  await w.labDo.submitEvidence(id, evidenceCommitment);
}

test("normal booking: pay, deliver, accept", async () => {
  const { path, id } = await pay();
  expect((await call(path)).body).toMatchObject({ status: "Funded", price: "1180000", actions: ["cancel"], dispute: null });
  expect((await call(`${path}/actions`, { action: "accept" })).status).toBe(409);
  await deliver(id, ["glucose_fasting", "hba1c"]);
  expect((await call(path)).body.actions).toEqual(["accept", "dispute"]);
  await w.send(w.member, (await call(`${path}/actions`, { action: "accept" })).body.transaction);
  expect((await call(path)).body).toMatchObject({ status: "Settled", actions: [] });
}, 30_000);

test("disputed booking: the ruling moves the money and shows in the lab's record", async () => {
  const { path, id } = await pay();
  await deliver(id, ["glucose_fasting"]);
  const before = await w.reads.balances(w.member.address);
  const { body } = await call(`${path}/actions`, { action: "dispute", reason: "incomplete" });
  expect(body.simulatedCourt).toBe(true);
  expect(body.publicEvidence.description).toContain("Reason code: incomplete");
  await w.send(w.member, body.transaction);
  const open = (await call(path)).body;
  expect(open).toMatchObject({ status: "Disputed", dispute: { simulatedCourt: true, url: null } });
  const record = `/labs/${w.lab.address.toLowerCase()}/record`;
  expect((await call(record)).body).toMatchObject({ openDisputes: 1, refundedAfterDispute: 0 });
  await w.simulateRuling(BigInt(open.dispute.id), 1);
  expect((await call(path)).body.status).toBe("Refunded");
  expect((await w.reads.balances(w.member.address)).available - before.available).toBe(1_180_000n);
  expect((await call(record)).body).toMatchObject({ bookings: 2, paid: 1, disputes: 1, openDisputes: 0, refundedAfterDispute: 1 });
}, 30_000);

test("cancel is offered early, a refund only after the lab missed the deadline", async () => {
  const { path } = await pay();
  expect((await call(`${path}/actions`, { action: "refund" })).body.error).toContain("Possible: cancel");
  await w.client.request({ method: "evm_increaseTime", params: [90_000] } as never);
  await w.client.request({ method: "evm_mine", params: [] } as never);
  skew = 90_000; // the local chain's clock runs a little ahead of ours
  expect((await call(path)).body.actions).toEqual(["refund"]);
  await w.send(w.member, (await call(`${path}/actions`, { action: "refund" })).body.transaction);
  expect((await call(path)).body.status).toBe("Refunded");
}, 30_000);

test("bad input is refused before anyone pays gas", async () => {
  const ticket = await w.ticket();
  const cheap = { ...signed(ticket), terms: { ...ticket.terms, price: 1n } };
  expect((await call("/agreements", cheap)).body.error).toContain("signature does not match");
  const costly = { ...ticket.terms, price: 9_000_000n };
  expect((await call("/agreements", { terms: costly, labSignature: await w.labDo.signTerms(costly) })).body.error).toContain("PriceAboveGroupPrice");
  expect((await call("/agreements", { ...signed(ticket), details: ticket.details })).status).toBe(400); // does not take what it does not need
  expect((await call(`/agreements/${ticket.terms.agreementId}`)).status).toBe(404);
  expect((await call("/agreements/0x12")).status).toBe(400);
  expect((await call("/labs/lab-1/record")).status).toBe(400);
}, 30_000);
