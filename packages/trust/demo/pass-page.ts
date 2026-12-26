// What the lab sees after scanning. The check runs on the lab's phone: signature first, then the escrow contract.
import type { Address } from "viem";
import { createTrust } from "../src/index.ts";

const page = globalThis as any; // the repo's TypeScript setup has no DOM types
const $ = (id: string) => page.document.getElementById(id);
const baht = (units: bigint) => `฿${(Number(units) / 1000).toLocaleString("en")}`;

async function run() {
  const { chainId, lab } = JSON.parse($("config").textContent) as { chainId: 31337; lab: Address };
  const trust = createTrust({ chainId, rpcUrl: `${page.location.origin}/rpc` });
  const { valid, problems, ticket } = await trust.checkPass(page.location.href, lab);
  $("card").className = valid ? "ok" : "bad";
  $("result").textContent = valid ? "✅ ตั๋วถูกต้อง" : "❌ ห้ามรับตั๋วนี้";
  $("service").textContent = `${ticket.details.service} · ${baht(ticket.terms.price)}`;
  const lines = valid ? ["แล็บเซ็นราคานี้จริง", "รายการตรวจไม่ถูกแก้", `เงิน ${baht(ticket.terms.price)} อยู่ใน escrow แล้ว`] : problems;
  $("lines").replaceChildren(...lines.map((text) => Object.assign(page.document.createElement("li"), { textContent: text })));
}
const start = () => run().catch((error: Error) => {
  $("card").className = "bad";
  $("result").textContent = "❌ อ่านตั๋วไม่ได้";
  $("service").textContent = error.message.split("\n")[0];
  $("lines").replaceChildren();
});
page.addEventListener("hashchange", start);
void start();
