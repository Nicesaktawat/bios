// `bun run pass:preview [file]`: writes a page with a real paid ticket and what the lab sees. For looking at only; the app's own UI is apps/web.
// Uses the escrow contract on a local chain with test money.
import { formatUnits } from "viem";
import { checkPass, passQr, passUrl, type Ticket } from "./src/index.ts";
import { localWorld } from "./test/world.ts";

const baht = (units: bigint) => `฿${(Number(formatUnits(units, 6)) * 1000).toLocaleString("en")}`;
const day = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" });
const w = await localWorld(9546);
try {
  const ticket = await w.ticket();
  await w.send(w.member, w.intents.open(ticket.terms, ticket.labSignature));
  const link = (t: Ticket) => passUrl("https://bios.example/pass", t);
  const scan = async (title: string, t: Ticket) => {
    const { valid, problems } = await checkPass(link(t), { domain: w.domain, reads: w.reads, lab: w.lab.address, now: Math.floor(Date.now() / 1000) });
    const rows = valid ? ["แล็บเซ็นราคานี้จริง", "รายการตรวจไม่ถูกแก้", `เงิน ${baht(t.terms.price)} อยู่ใน escrow แล้ว`] : problems;
    return `<section class="${valid ? "ok" : "bad"}"><h2>${title}</h2><p class="big">${valid ? "✅ ตั๋วถูกต้อง" : "❌ ห้ามรับตั๋วนี้"}</p>
    <p>${t.details.service} · <b>${baht(t.terms.price)}</b></p><ul>${rows.map((r) => `<li>${r}</li>`).join("")}</ul></section>`;
  };
  const { terms: a, details: d } = ticket;
  const file = process.argv[2] ?? "booking-pass.html";
await Bun.write(file, `<!doctype html><html lang="th"><meta charset="utf-8"><title>Booking Pass preview</title><style>
body{margin:0;padding:32px;background:#0c1114;color:#e9f0ee;font:16px/1.5 system-ui,sans-serif;display:flex;gap:24px;justify-content:center;align-items:flex-start}
section{background:#151d21;border-radius:16px;padding:24px;width:320px}h2{font-size:14px;color:#9fb0ab;margin:0 0 12px;font-weight:600}
img{width:100%;border-radius:8px;display:block;margin:16px 0}.big{font-size:22px;font-weight:700;margin:0 0 8px}dl{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;margin:0}dd{margin:0;text-align:right;font-weight:600}dt{color:#9fb0ab}
.ok{border-top:4px solid #35c58a}.bad{border-top:4px solid #ff6b5e}.col{display:grid;gap:24px}ul{padding-left:20px;margin:8px 0 0}small{color:#9fb0ab}
</style><section><h2>มือถือสมาชิก</h2><p class="big">BIOS Booking Pass</p><p>${d.service}<br>${d.labName}</p><img alt="Booking Pass QR" src="${await passQr(link(ticket))}">
<dl><dt>จ่ายเข้า escrow แล้ว</dt><dd>${baht(a.price)}</dd><dt>ใช้ได้ถึง</dt><dd>${day(a.deliverBy)}</dd><dt>ต้องจ่ายเพิ่มที่แล็บ</dt><dd>฿0</dd></dl><p><small>ข้อมูลจำลองทั้งหมด</small></p></section>
<div class="col">${await scan("แล็บสแกนตั๋วจริง", ticket)}${await scan("มีคนแก้ราคาเป็น ฿900", { ...ticket, terms: { ...a, price: 900_000n } })}</div></html>`);
console.log(`Wrote ${file}. QR link is ${link(ticket).length} characters`);
} finally {
  w.chain.stop();
}
