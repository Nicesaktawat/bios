import { afterAll, beforeAll, expect, test } from "bun:test";
import { checkPass, checkReport, passQr, passUrl, readPass, sealReport, ticketProblems, type Ticket } from "../src/index.ts";
import { localWorld } from "./world.ts";

let w: Awaited<ReturnType<typeof localWorld>>;
let paid: Ticket;
const now = () => Math.floor(Date.now() / 1000);
const check = (t: Ticket, o = {}) => checkPass(passUrl("https://bios.test/pass", t), { domain: w.domain, reads: w.reads, lab: w.lab.address, now: now(), ...o });

beforeAll(async () => {
  w = await localWorld(23000 + Math.floor(Math.random() * 1000));
  paid = await w.ticket();
  await w.send(w.member, w.intents.open(paid.terms, paid.labSignature));
}, 60_000);
afterAll(() => w?.chain.stop());

test("a paid ticket survives the QR link and is valid", async () => {
  const url = passUrl("https://bios.test/pass", paid);
  expect(readPass(url)).toEqual(paid);
  expect(await check(paid)).toMatchObject({ valid: true, problems: [], status: "Funded" });
  expect(await passQr(url)).toStartWith("data:image/png;base64,");
  expect(url.length).toBeLessThan(1200); // still easy to scan
});

test("changing any field is caught without a network", async () => {
  const { terms, details, salt } = paid;
  const other = w.members[1]!.address;
  const changed: Ticket[] = [
    ...Object.entries({
      agreementId: salt, member: other, provider: other, commitmentId: 99n, price: 900_000n, feeBps: 1, quoteExpiry: 1n, cancelBy: 1n, deliverBy: terms.deliverBy + 1n, reviewWindow: 7200, termsCommitment: salt,
    }).map(([field, value]) => ({ ...paid, terms: { ...terms, [field]: value } })),
    { ...paid, salt: terms.agreementId }, { ...paid, details: { ...details, items: ["hba1c"] } }, { ...paid, details: { ...details, service: "x" } }, { ...paid, details: { ...details, labName: "x" } },
  ];
  expect(changed).toHaveLength(15);
  for (const t of changed) expect(await ticketProblems(w.domain, t)).not.toEqual([]);
  expect(await ticketProblems({ ...w.domain, chainId: 1 }, paid)).toEqual(["The lab's signature does not match"]);
});

test("a genuine ticket is refused when unpaid, late, for another lab or already used", async () => {
  expect((await check(await w.ticket())).problems).toEqual(["Not paid into escrow yet"]);
  expect((await check(paid, { now: Number(paid.terms.deliverBy) + 1 })).problems).toEqual(["The delivery deadline has passed"]);
  expect((await check(paid, { lab: w.members[1]!.address })).problems).toEqual(["This pass is for another lab"]);
  const used = await w.ticket();
  await w.send(w.member, w.intents.open(used.terms, used.labSignature));
  await w.labDo.start(used.terms.agreementId);
  expect((await check(used)).problems).toEqual(["This pass was already used"]);
}, 30_000);

test("the lab cannot sign one ticket and hold money for another", async () => {
  const cheaper = { ...paid, terms: { ...paid.terms, price: 1_000_000n } };
  const signed = { ...cheaper, labSignature: await w.labDo.signTerms(cheaper.terms) };
  expect((await check(signed)).problems).toEqual(["The escrow holds different terms"]);
});

test("the member can prove which report belongs to the booking, and what is missing", async () => {
  const { agreementId } = paid.terms;
  const report = { agreementId, collectedAt: "2026-12-26", synthetic: true as const, results: [{ item: "glucose_fasting", value: 91.3377, unit: "mg/dL" }] };
  const { sealed, evidenceCommitment } = sealReport(report);
  await w.labDo.start(agreementId);
  await w.labDo.submitEvidence(agreementId, evidenceCommitment);
  const onChain = { agreementId, evidenceCommitment: (await w.reads.agreement(agreementId)).evidenceCommitment, ordered: paid.details.items };
  expect(checkReport(sealed, onChain)).toMatchObject({ missing: ["hba1c"], complete: false });
  expect(() => checkReport({ ...sealed, text: sealed.text.replace("91.3377", "80") }, onChain)).toThrow("not the report");
  const foreign = sealReport({ ...report, agreementId: paid.salt });
  expect(() => checkReport(foreign.sealed, { ...onChain, evidenceCommitment: foreign.evidenceCommitment })).toThrow("another booking");
});

test("rubbish is not a pass", () => {
  for (const bad of ["", "https://bios.test/pass", "https://bios.test/pass#%%%", "https://bios.test/pass#W10"]) expect(() => readPass(bad)).toThrow("not a BIOS Booking Pass");
});
