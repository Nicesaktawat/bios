// The Booking Pass: a QR code the member shows at the lab. It carries the signed agreement itself,
// so the lab checks signatures instead of trusting our server.
import QRCode from "qrcode";
import { bytesToHex, getAddress, hexToBytes, isAddressEqual, type Address, type Hex } from "viem";
import { agreementProblems, SignedAgreement, type TrustDomain } from "./agreement.ts";
import type { Registry, Status } from "./registry.ts";

const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const pack = (hex: Hex) => toBase64Url(hexToBytes(hex));
const unpack = (text: string) => bytesToHex(fromBase64Url(text));

/** Everything after `#` stays in the scanning browser and is never sent to the web server. */
export function passUrl(base: string, s: SignedAgreement) {
  const { agreement: a, details: d } = s;
  const fields = [1, pack(a.id), pack(a.member), pack(a.lab), `${a.price}`, `${a.compensation}`, `${a.serviceBy}`,
    pack(a.detailsCommitment), d.labName, d.service, d.items, pack(s.salt), pack(s.memberSig), pack(s.labSig)];
  const url = new URL(base);
  url.hash = toBase64Url(new TextEncoder().encode(JSON.stringify(fields)));
  return url.href;
}

/** Throws on anything that is not a pass. A readable pass is not yet a valid one: use `checkPass`. */
export function readPass(url: string): SignedAgreement {
  try {
    const f = JSON.parse(new TextDecoder().decode(fromBase64Url(new URL(url).hash.slice(1))));
    if (f[0] !== 1 || f.length !== 14) throw new Error();
    return SignedAgreement.parse({
      agreement: {
        id: unpack(f[1]), member: getAddress(unpack(f[2])), lab: getAddress(unpack(f[3])), price: BigInt(f[4]), compensation: BigInt(f[5]), serviceBy: BigInt(f[6]),
        detailsCommitment: unpack(f[7]),
      },
      details: { labName: f[8], service: f[9], items: f[10] }, salt: unpack(f[11]), memberSig: unpack(f[12]), labSig: unpack(f[13]),
    });
  } catch {
    throw new Error("This is not a BIOS Booking Pass");
  }
}

export const passQr = (url: string) => QRCode.toDataURL(url, { errorCorrectionLevel: "L", margin: 2, scale: 6 });

const NOT_USABLE: Partial<Record<Status, string>> = {
  None: "This agreement is not on chain", Completed: "This pass was already used", Disputed: "This agreement is in dispute",
  Upheld: "This agreement was closed by a ruling", Rejected: "This agreement was closed by a ruling",
};

/** The lab's check. `lab` is the wallet of the lab that scans, so another lab's pass is refused. */
export async function checkPass(url: string, o: { domain: TrustDomain; registry: Pick<Registry, "status">; lab: Address; now: number }) {
  const pass = readPass(url);
  const problems = await agreementProblems(o.domain, pass);
  if (!isAddressEqual(pass.agreement.lab, o.lab)) problems.push("This pass is for another lab");
  if (pass.agreement.serviceBy < BigInt(o.now)) problems.push("The agreement has expired");
  const status = await o.registry.status(pass.agreement.id);
  if (NOT_USABLE[status]) problems.push(NOT_USABLE[status]);
  return { valid: problems.length === 0, problems, status, pass };
}
