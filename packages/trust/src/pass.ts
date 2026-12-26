// The Booking Pass: a QR code the member shows at the lab. It carries the whole ticket,
// so the lab checks its own signature and the chain instead of trusting our server.
import type { AgreementStatus, chainReads } from "@plc/protocol/chain";
import QRCode from "qrcode";
import { bytesToHex, getAddress, hexToBytes, isAddressEqual, type Address, type Hex } from "viem";
import { Ticket, ticketProblems, type EscrowDomain } from "./ticket.ts";

const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const pack = (hex: Hex) => toBase64Url(hexToBytes(hex));
const unpack = (text: string) => bytesToHex(fromBase64Url(text));

/** Everything after `#` stays in the scanning browser and is never sent to the web server. */
export function passUrl(base: string, t: Ticket) {
  const { terms: a, details: d } = t;
  const fields = [1, pack(a.agreementId), pack(a.member), pack(a.provider), `${a.commitmentId}`, `${a.price}`, a.feeBps, `${a.quoteExpiry}`, `${a.cancelBy}`,
    `${a.deliverBy}`, a.reviewWindow, pack(a.termsCommitment), pack(t.labSignature), pack(t.salt), d.labName, d.service, d.items];
  const url = new URL(base);
  url.hash = toBase64Url(new TextEncoder().encode(JSON.stringify(fields)));
  return url.href;
}

/** Throws on anything that is not a pass. A readable pass is not yet a valid one: use `checkPass`. */
export function readPass(url: string): Ticket {
  try {
    const f = JSON.parse(new TextDecoder().decode(fromBase64Url(new URL(url).hash.slice(1))));
    if (f[0] !== 1 || f.length !== 17) throw new Error();
    return Ticket.parse({
      terms: {
        agreementId: unpack(f[1]), member: getAddress(unpack(f[2])), provider: getAddress(unpack(f[3])), commitmentId: f[4], price: f[5], feeBps: f[6],
        quoteExpiry: f[7], cancelBy: f[8], deliverBy: f[9], reviewWindow: f[10], termsCommitment: unpack(f[11]),
      },
      labSignature: unpack(f[12]), salt: unpack(f[13]), details: { labName: f[14], service: f[15], items: f[16] },
    });
  } catch {
    throw new Error("This is not a BIOS Booking Pass");
  }
}

export const passQr = (url: string) => QRCode.toDataURL(url, { errorCorrectionLevel: "L", margin: 2, scale: 6 });

const NOT_USABLE: Partial<Record<AgreementStatus, string>> = {
  None: "Not paid into escrow yet", InProgress: "This pass was already used", EvidenceSubmitted: "This pass was already used", Settled: "This pass was already used",
  Disputed: "This booking is in dispute", Refunded: "This booking was refunded", SplitSettlement: "This booking was closed by a split",
};

/** The lab's check. `lab` is the wallet of the lab that scans, so another lab's pass is refused. */
export async function checkPass(url: string, o: { domain: EscrowDomain; reads: Pick<ReturnType<typeof chainReads>, "agreement">; lab: Address; now: number }) {
  const ticket = readPass(url);
  const { terms } = ticket;
  const problems = await ticketProblems(o.domain, ticket);
  if (!isAddressEqual(terms.provider, o.lab)) problems.push("This pass is for another lab");
  if (terms.deliverBy < BigInt(o.now)) problems.push("The delivery deadline has passed");
  const paid = await o.reads.agreement(terms.agreementId);
  if (NOT_USABLE[paid.status]) problems.push(NOT_USABLE[paid.status]!);
  if (paid.status !== "None" && (paid.price !== terms.price || paid.termsCommitment !== terms.termsCommitment || !isAddressEqual(paid.member, terms.member) || !isAddressEqual(paid.provider, terms.provider))) {
    problems.push("The escrow holds different terms");
  }
  return { valid: problems.length === 0, problems, status: paid.status, ticket };
}
