// `bun run pass:demo`: shows a paid ticket's QR code, and the page a phone on the same Wi-Fi opens when it scans it.
// Uses the escrow contract on a local chain, with test wallets and test money. Stop with Ctrl-C.
import { networkInterfaces } from "node:os";
import { passQr, passUrl } from "../src/index.ts";
import { localWorld } from "../test/world.ts";

const PORT = Number(process.env.PORT ?? 4400);
/** Phones may read the chain through this page. They cannot send transactions or control it. */
const READS = new Set(["eth_call", "eth_chainId", "eth_blockNumber"]);

const ips = Object.entries(networkInterfaces()).filter(([name]) => name.startsWith("en"))
  .flatMap(([, list]) => list ?? []).filter((i) => i.family === "IPv4" && !i.internal).map((i) => i.address);
const host = process.env.HOST_IP ?? ips[0];
if (!host) throw new Error("No Wi-Fi address found. Connect to Wi-Fi or a phone hotspot first");

const bundle = await Bun.build({ entrypoints: [`${import.meta.dir}/pass-page.ts`], target: "browser", minify: true });
if (!bundle.success) throw new Error(bundle.logs.join("\n"));
const script = await bundle.outputs[0]!.text();

const w = await localWorld(9547);
const stop = () => { w.chain.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
const ticket = await w.ticket();
const id = ticket.terms.agreementId;
await w.send(w.member, w.intents.open(ticket.terms, ticket.labSignature));
const link = passUrl(`http://${host}:${PORT}/pass`, ticket);
const forged = passUrl(`http://${host}:${PORT}/pass`, { ...ticket, terms: { ...ticket.terms, price: 900_000n } });

const shell = (title: string, body: string) => new Response(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>
body{margin:0;padding:24px;background:#0c1114;color:#e9f0ee;font:17px/1.5 system-ui,sans-serif}main{display:flex;flex-wrap:wrap;gap:24px;justify-content:center}
section{background:#151d21;border-radius:16px;padding:24px;width:100%;max-width:340px;box-sizing:border-box}h1,h2{font-size:20px;margin:0 0 8px}img{width:100%;border-radius:8px;display:block;margin:16px 0}
.ok{border-top:6px solid #35c58a}.bad{border-top:6px solid #ff6b5e}#result{font-size:26px;font-weight:700;margin:0 0 8px}ul{padding-left:20px}small{color:#9fb0ab}
button{font:inherit;font-weight:600;padding:12px 16px;border:0;border-radius:10px;background:#35c58a;color:#08130e;cursor:pointer}button:disabled{background:#4b5a55;cursor:default}
</style></head><body>${body}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

const member = shell("BIOS Booking Pass", `<main><section><h1>ตั๋วจริง</h1><p>${ticket.details.service}<br>จ่ายเข้า escrow แล้ว ฿1,180</p><img id="real" alt="Real pass" src="${await passQr(link)}"></section>
<section><h2>ตั๋วที่ถูกแก้ราคาเป็น ฿900</h2><p>${ticket.details.service}<br>ลายเซ็นแล็บไม่ตรง</p><img id="forged" alt="Changed pass" src="${await passQr(forged)}"></section>
<section><h2>แล็บใช้ตั๋วแล้ว</h2><p>กดแล้วสแกนตั๋วจริงซ้ำ ต้องใช้ไม่ได้</p><button id="use">แล็บเริ่มตรวจ</button><p id="said" role="status"></p><p><small>ข้อมูลจำลองทั้งหมด chain ในเครื่อง เงินทดสอบ</small></p></section></main>
<script>const b=document.getElementById("use");b.onclick=async()=>{b.disabled=true;const r=await fetch("/use",{method:"POST"});document.getElementById("said").textContent=r.ok?"ใช้ตั๋วแล้ว ลองสแกนอีกครั้ง":"ทำไม่ได้"}</script>`);
const memberHtml = await member.text();
const scanned = await shell("ตรวจตั๋ว BIOS", `<main><section id="card"><p id="result">กำลังตรวจ…</p><p id="service"></p><ul id="lines"></ul><p><small>มือถือเครื่องนี้ตรวจลายเซ็นและ contract เอง ข้อมูลจำลอง</small></p></section></main>
<script type="application/json" id="config">${JSON.stringify({ chainId: w.domain.chainId, lab: w.lab.address })}</script><script type="module" src="/pass.js"></script>`).text();
const html = (text: string) => new Response(text, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

Bun.serve({
  hostname: "0.0.0.0", port: PORT, maxRequestBodySize: 20_000,
  async fetch(request, server) {
    const { pathname, hostname } = new URL(request.url);
    const here = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(server.requestIP(request)?.address ?? "") && ["localhost", "127.0.0.1"].includes(hostname);
    if (pathname === "/pass") return html(scanned);
    if (pathname === "/pass.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
    if (pathname === "/rpc" && request.method === "POST") {
      const body = await request.json().catch(() => null) as { method?: string } | null;
      if (!body?.method || !READS.has(body.method)) return new Response("Not allowed", { status: 403 });
      return fetch(w.chain.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    }
    // The member's own screen: this computer only.
    if (!here) return new Response("Not found", { status: 404 });
    if (pathname === "/") return html(memberHtml);
    if (pathname === "/use" && request.method === "POST" && request.headers.get("origin") === new URL(request.url).origin) {
      return w.labDo.start(id).then(() => new Response("ok"), () => new Response("refused", { status: 409 }));
    }
    return new Response("Not found", { status: 404 });
  },
});
console.log(`Ready. Open http://localhost:${PORT} on this computer, then scan the QR with a phone on the same Wi-Fi (${host})`);
