// One service agreement, signed by the member and the lab. Signing is free: it is a message, not a transaction.
import { newAgreementId, newSalt, saltedCommitment } from "@plc/protocol/chain";
import { isAddress, isAddressEqual, keccak256, recoverTypedDataAddress, stringToHex, type Address, type Hex } from "viem";
import { z } from "zod";

const zAddress = z.string().refine((v) => isAddress(v), "not an address").transform((v) => v as Address);
const zBytes32 = z.string().regex(/^0x[0-9a-f]{64}$/).transform((v) => v as Hex);
const zSignature = z.string().regex(/^0x[0-9a-f]{130}$/).transform((v) => v as Hex);
const zUint = z.bigint().nonnegative();

/** The public part. Field order is part of the signature. PROPOSED: the registry contract must use the same fields. */
export const Agreement = z.strictObject({
  id: zBytes32,
  member: zAddress,
  lab: zAddress,
  /** Paid at the lab. 6 decimals, like USDC. */
  price: zUint,
  /** Paid to the member from the lab's bond if the lab breaks the agreement. */
  compensation: zUint,
  /** Unix seconds. The service must be delivered by then. */
  serviceBy: zUint,
  /** Hides `Details` on chain. */
  detailsCommitment: zBytes32,
});
export type Agreement = z.infer<typeof Agreement>;

/** The private part: only for the member and the lab, never on chain. */
export const Details = z.strictObject({ labName: z.string().max(60), service: z.string().max(80), items: z.array(z.string().max(40)).min(1).max(12) });
export type Details = z.infer<typeof Details>;

export const SignedAgreement = z.strictObject({ agreement: Agreement, details: Details, salt: zBytes32, memberSig: zSignature, labSig: zSignature });
export type SignedAgreement = z.infer<typeof SignedAgreement>;

export type TrustDomain = { chainId: number; registry: Address };
type Draft = Pick<Agreement, "member" | "lab" | "price" | "compensation" | "serviceBy">;

const commitment = (details: Details, salt: Hex) =>
  saltedCommitment(salt, keccak256(stringToHex(JSON.stringify([details.labName, details.service, details.items]))));

export function newAgreement(draft: Draft, details: Details) {
  const salt = newSalt();
  return { agreement: Agreement.parse({ ...draft, id: newAgreementId(), detailsCommitment: commitment(Details.parse(details), salt) }), details, salt };
}

/** What both wallets sign. Works with `signTypedData` in wagmi, viem, MetaMask and Privy. */
export const agreementTypedData = (d: TrustDomain, message: Agreement) => ({
  domain: { name: "BIOS Agreement", version: "1", chainId: d.chainId, verifyingContract: d.registry },
  types: {
    Agreement: [
      { name: "id", type: "bytes32" }, { name: "member", type: "address" }, { name: "lab", type: "address" },
      { name: "price", type: "uint256" }, { name: "compensation", type: "uint256" }, { name: "serviceBy", type: "uint64" },
      { name: "detailsCommitment", type: "bytes32" },
    ],
  },
  primaryType: "Agreement", message,
}) as const;

const signedBy = async (d: TrustDomain, agreement: Agreement, signer: Address, signature: Hex) => {
  try {
    return isAddressEqual(signer, await recoverTypedDataAddress({ ...agreementTypedData(d, agreement), signature }));
  } catch {
    return false;
  }
};

/** Empty when everything matches. Runs in a browser, a server or a phone, with no network. */
export async function agreementProblems(d: TrustDomain, s: SignedAgreement) {
  const [member, lab] = await Promise.all([signedBy(d, s.agreement, s.agreement.member, s.memberSig), signedBy(d, s.agreement, s.agreement.lab, s.labSig)]);
  return [
    ...(member ? [] : ["The member's signature does not match"]),
    ...(lab ? [] : ["The lab's signature does not match"]),
    ...(commitment(s.details, s.salt) === s.agreement.detailsCommitment ? [] : ["The service details were changed"]),
  ];
}
