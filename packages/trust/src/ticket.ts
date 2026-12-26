// A ticket is the lab's signed terms for one booking (the escrow contract's own `Terms`), plus the readable details.
// The member agrees by paying those exact terms into the escrow, so no second signature is needed.
import { FEE_BPS, newAgreementId, newSalt, saltedCommitment, termsDomain, termsTypes, type Terms } from "@plc/protocol/chain";
import { isAddress, isAddressEqual, keccak256, recoverTypedDataAddress, stringToHex, type Address, type Hex } from "viem";
import { z } from "zod";

const zAddress = z.string().refine((v) => isAddress(v), "not an address").transform((v) => v as Address);
export const zBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((v) => v.toLowerCase() as Hex);
const zSignature = z.string().regex(/^0x[0-9a-fA-F]{130}$/).transform((v) => v.toLowerCase() as Hex);
/** Decimal strings in JSON, bigints in code. */
const zUint = z.union([z.string().regex(/^\d{1,78}$/), z.bigint().nonnegative()]).transform((v) => BigInt(v));

export const zTerms = z.strictObject({
  agreementId: zBytes32, member: zAddress, provider: zAddress, commitmentId: zUint, price: zUint, feeBps: z.number().int().min(0).max(10_000),
  quoteExpiry: zUint, cancelBy: zUint, deliverBy: zUint, reviewWindow: z.number().int().min(0).max(0xffffffff), termsCommitment: zBytes32,
}) satisfies z.ZodType<Terms>;

/** Private: for the member and the lab only. Never on chain, and never sent to our API. */
export const Details = z.strictObject({ labName: z.string().max(60), service: z.string().max(80), items: z.array(z.string().max(40)).min(1).max(12) });
export type Details = z.infer<typeof Details>;

export const SignedTerms = z.strictObject({ terms: zTerms, labSignature: zSignature });
export type SignedTerms = z.infer<typeof SignedTerms>;
export const Ticket = z.strictObject({ ...SignedTerms.shape, details: Details, salt: zBytes32 });
export type Ticket = z.infer<typeof Ticket>;

export type EscrowDomain = { chainId: number; escrow: Address };

const detailsCommitment = (d: Details, salt: Hex) => saltedCommitment(salt, keccak256(stringToHex(JSON.stringify([d.labName, d.service, d.items]))));

/** For the lab agent. Sign `terms` with `labActions().signTerms`. */
export function newTicket(draft: Omit<Terms, "agreementId" | "feeBps" | "termsCommitment">, details: Details) {
  const salt = newSalt();
  const terms: Terms = { ...draft, agreementId: newAgreementId(), feeBps: FEE_BPS, termsCommitment: detailsCommitment(Details.parse(details), salt) };
  return { terms, details, salt };
}

export async function isSignedByLab(d: EscrowDomain, { terms, labSignature }: SignedTerms) {
  try {
    const signer = await recoverTypedDataAddress({ domain: termsDomain(d.chainId, d.escrow), types: termsTypes, primaryType: "Terms", message: terms, signature: labSignature });
    return isAddressEqual(signer, terms.provider);
  } catch {
    return false;
  }
}

/** Empty when the ticket is genuine. Needs no network. The member's app runs this before asking to pay. */
export async function ticketProblems(d: EscrowDomain, t: Ticket) {
  return [
    ...(await isSignedByLab(d, t) ? [] : ["The lab's signature does not match"]),
    ...(detailsCommitment(t.details, t.salt) === t.terms.termsCommitment ? [] : ["The service details were changed"]),
  ];
}
