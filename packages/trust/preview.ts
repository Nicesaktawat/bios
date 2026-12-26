// `bun run pass:preview [file]`: writes a page with a real signed pass and what the lab sees. For looking at only; the app's own UI is apps/web.
// SIMULATED: test keys and an in-memory registry.
import { formatUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { agreementTypedData, checkPass, fakeRegistry, newAgreement, passQr, passUrl, type SignedAgreement } from "./src/index.ts";

const domain = { chainId: 31337, registry: "0x00000000000000000000000000000000000B1057" } as const;
const [member, lab] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
const now = Math.floor(Date.now() / 1000);
const baht = (units: bigint) => `฿${(Number(formatUnits(units, 6)) * 1000).toLocaleString("en")}`;
const day = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" });

const draft = newAgreement(
  { member: member.address, lab: lab.address, price: 1_100_000n, compensation: 400_000n, serviceBy: BigInt(now + 4 * 86_400) },
  { labName: "Lab B (synthetic)", service: "ตรวจน้ำตาล + HbA1c", items: ["glucose_fasting", "hba1c"] });
const data = agreementTypedData(domain, draft.agreement);
const signed: SignedAgreement = { ...draft, memberSig: await member.signTypedData(data), labSig: await lab.signTypedData(data) };
const registry = fakeRegistry(domain);
await registry.record(signed);

const url = passUrl("https://bios.example/pass", signed);
const forged = passUrl("https://bios.example/pass", { ...signed, agreement: { ...signed.agreement, price: 900_000n } });
const scan = async (title: string, link: string) => {
  const { valid, problems, pass } = await checkPass(link, { domain, registry, lab: lab.address, now });
  const rows = valid ? ["สมาชิกเซ็นแล้ว", "แล็บเซ็นแล้ว", "อยู่ในทะเบียนข้อตกลง (จำลอง)"] : problems;
  return `<section class="${valid ? "ok" : "bad"}"><h2>${title}</h2><p class="big">${valid ? "✅ ตั๋วถูกต้อง" : "❌ ห้ามรับตั๋วนี้"}</p>
    <p>${pass.details.service} · <b>${baht(pass.agreement.price)}</b></p><ul>${rows.map((r) => `<li>${r}</li>`).join("")}</ul></section>`;
};
const { agreement: a, details: d } = signed;
const file = process.argv[2] ?? "booking-pass.html";
await Bun.write(file, `<!doctype html><html lang="th"><meta charset="utf-8"><title>Booking Pass preview</title><style>
body{margin:0;padding:32px;background:#0c1114;color:#e9f0ee;font:16px/1.5 system-ui,sans-serif;display:flex;gap:24px;justify-content:center;align-items:flex-start}
section{background:#151d21;border-radius:16px;padding:24px;width:320px}h2{font-size:14px;color:#9fb0ab;margin:0 0 12px;font-weight:600}
img{width:100%;border-radius:8px;display:block;margin:16px 0}.big{font-size:22px;font-weight:700;margin:0 0 8px}dl{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;margin:0}dd{margin:0;text-align:right;font-weight:600}dt{color:#9fb0ab}
.ok{border-top:4px solid #35c58a}.bad{border-top:4px solid #ff6b5e}.col{display:grid;gap:24px}ul{padding-left:20px;margin:8px 0 0}small{color:#9fb0ab}
</style><section><h2>มือถือสมาชิก</h2><p class="big">BIOS Booking Pass</p><p>${d.service}<br>${d.labName}</p><img alt="Booking Pass QR" src="${await passQr(url)}">
<dl><dt>จ่ายที่แล็บ</dt><dd>${baht(a.price)}</dd><dt>ใช้ได้ถึง</dt><dd>${day(a.serviceBy)}</dd><dt>ชดเชยถ้าแล็บผิดสัญญา</dt><dd>${baht(a.compensation)}</dd></dl><p><small>ข้อมูลจำลองทั้งหมด</small></p></section>
<div class="col">${await scan("แล็บสแกนตั๋วจริง", url)}${await scan("มีคนแก้ราคาเป็น ฿900", forged)}</div></html>`);
console.log(`Wrote ${file}. QR link is ${url.length} characters`);
