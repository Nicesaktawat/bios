import { expect, test } from "bun:test";
import { zeroAddress, type LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { agreementTypedData, checkPass, fakeRegistry, newAgreement, passQr, passUrl, readPass, type SignedAgreement } from "../src/index.ts";

const domain = { chainId: 31337, registry: "0x00000000000000000000000000000000000B1057" } as const;
const now = 1_800_000_000;
const key = () => privateKeyToAccount(generatePrivateKey());
const [member, lab] = [key(), key()];

async function signed(memberSigner: LocalAccount = member, labSigner: LocalAccount = lab): Promise<SignedAgreement> {
  const draft = newAgreement(
    { member: member.address, lab: lab.address, price: 1_100_000n, compensation: 400_000n, serviceBy: BigInt(now + 86_400) },
    { labName: "Lab B (synthetic)", service: "ตรวจน้ำตาลและ HbA1c", items: ["glucose_fasting", "hba1c"] });
  const data = agreementTypedData(domain, draft.agreement);
  return { ...draft, memberSig: await memberSigner.signTypedData(data), labSig: await labSigner.signTypedData(data) };
}
async function world() {
  const registry = fakeRegistry(domain);
  const s = await signed();
  await registry.record(s);
  const check = (pass: SignedAgreement, o = {}) => checkPass(passUrl("https://bios.test/pass", pass), { domain, registry, lab: lab.address, now, ...o });
  return { registry, s, check };
}

test("a real pass survives the QR link and is valid", async () => {
  const { s, check } = await world();
  const url = passUrl("https://bios.test/pass", s);
  expect(readPass(url)).toEqual(s);
  expect(await check(s)).toMatchObject({ valid: true, problems: [], status: "Active" });
  expect(await passQr(url)).toStartWith("data:image/png;base64,");
  expect(url.length).toBeLessThan(1200); // still easy to scan
});

test("changing any field after signing is caught", async () => {
  const { s, check } = await world();
  const a = s.agreement;
  const other = key().address;
  const changes: SignedAgreement[] = [
    { ...s, agreement: { ...a, price: 900_000n } }, { ...s, agreement: { ...a, compensation: 9_000_000n } },
    { ...s, agreement: { ...a, serviceBy: a.serviceBy + 1n } }, { ...s, agreement: { ...a, member: other } },
    { ...s, agreement: { ...a, lab: other } }, { ...s, agreement: { ...a, id: s.salt } }, { ...s, agreement: { ...a, detailsCommitment: s.salt } },
    { ...s, salt: a.id }, { ...s, details: { ...s.details, items: ["glucose_fasting"] } }, { ...s, details: { ...s.details, service: "x" } },
    { ...s, details: { ...s.details, labName: "x" } }, { ...s, memberSig: s.labSig }, { ...s, labSig: s.memberSig },
  ];
  for (const changed of changes) expect((await check(changed)).valid).toBe(false);
  expect((await check(changes[0]!)).problems).toEqual(["The member's signature does not match", "The lab's signature does not match"]);
});

test("both sides must sign, on this chain and contract", async () => {
  const { registry, s } = await world();
  await expect(registry.record(await signed(lab, lab))).rejects.toThrow("member's signature");
  await expect(registry.record(await signed(member, member))).rejects.toThrow("lab's signature");
  for (const wrong of [{ ...domain, chainId: 1 }, { ...domain, registry: zeroAddress }]) await expect(fakeRegistry(wrong).record(s)).rejects.toThrow("signature");
});

test("a signed pass is refused when it is not on chain, used, expired or for another lab", async () => {
  const { registry, s, check } = await world();
  expect((await check(await signed())).problems).toEqual(["This agreement is not on chain"]);
  expect((await check(s, { now: now + 86_401 })).problems).toEqual(["The agreement has expired"]);
  expect((await check(s, { lab: key().address })).problems).toEqual(["This pass is for another lab"]);
  registry.set(s.agreement.id, "Completed");
  expect((await check(s)).problems).toEqual(["This pass was already used"]);
});

test("the public part does not name the service", async () => {
  const { registry } = await world();
  const publicText = JSON.stringify(registry.seen, (_, v) => (typeof v === "bigint" ? `${v}` : v));
  for (const secret of ["hba1c", "glucose", "ตรวจ", "Lab B"]) expect(publicText).not.toContain(secret);
});

test("rubbish is not a pass", () => {
  for (const bad of ["", "https://bios.test/pass", "https://bios.test/pass#%%%", "https://bios.test/pass#W10"]) expect(() => readPass(bad)).toThrow("not a BIOS Booking Pass");
});
