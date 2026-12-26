import type { Address, Hex } from "viem";

/** EIP-712 `Terms`, fixed by contracts/src/interfaces/IServiceEscrow.sol. Field order is part of the format. */
export const termsTypes = {
  Terms: [
    { name: "agreementId", type: "bytes32" },
    { name: "member", type: "address" },
    { name: "provider", type: "address" },
    { name: "commitmentId", type: "uint256" },
    { name: "price", type: "uint256" },
    { name: "feeBps", type: "uint16" },
    { name: "quoteExpiry", type: "uint64" },
    { name: "cancelBy", type: "uint64" },
    { name: "deliverBy", type: "uint64" },
    { name: "reviewWindow", type: "uint32" },
    { name: "termsCommitment", type: "bytes32" },
  ],
} as const;

export type Terms = {
  agreementId: Hex;
  member: Address;
  provider: Address;
  commitmentId: bigint;
  price: bigint;
  feeBps: number;
  quoteExpiry: bigint;
  cancelBy: bigint;
  deliverBy: bigint;
  reviewWindow: number;
  termsCommitment: Hex;
};

export const FEE_BPS = 500;

export function termsDomain(chainId: number, escrow: Address) {
  return { name: "ServiceEscrow", version: "1", chainId, verifyingContract: escrow } as const;
}
