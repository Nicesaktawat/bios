import { zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { longevityTreasuryAbi, serviceEscrowAbi } from "./abi/index.ts";
import type { SupportedChainId } from "./client.ts";
import { getDeployment } from "./deployments.ts";

// Same order as the Solidity enums.
export const OFFER_STATUS = ["None", "Open", "Active", "Failed"] as const;
export const COMMITMENT_STATUS = ["None", "Reserved", "Consumed", "Released"] as const;
export const AGREEMENT_STATUS = ["None", "Funded", "InProgress", "EvidenceSubmitted", "Disputed", "Settled", "Refunded", "SplitSettlement"] as const;
/** What each Kleros ruling number does. Fixed by ServiceEscrow.sol and the dispute template. */
export const RULINGS = ["refused, so split", "refund", "pay the lab", "split"] as const;
export type AgreementStatus = (typeof AGREEMENT_STATUS)[number];

export function chainReads(client: PublicClient, chainId: SupportedChainId) {
  const d = getDeployment(chainId);
  const treasury = { address: d.treasury, abi: longevityTreasuryAbi } as const;
  const escrow = { address: d.escrow, abi: serviceEscrowAbi } as const;

  return {
    async balances(member: Address) {
      const [available, reserved] = await Promise.all([
        client.readContract({ ...treasury, functionName: "available", args: [member] }),
        client.readContract({ ...treasury, functionName: "reserved", args: [member] }),
      ]);
      return { available, reserved };
    },
    offerCount: () => client.readContract({ ...treasury, functionName: "offerCount" }),
    async offer(offerId: bigint) {
      const o = await client.readContract({ ...treasury, functionName: "getOffer", args: [offerId] });
      return { ...o, status: OFFER_STATUS[o.status]! };
    },
    async commitment(commitmentId: bigint) {
      const c = await client.readContract({ ...treasury, functionName: "getCommitment", args: [commitmentId] });
      return { ...c, status: COMMITMENT_STATUS[c.status]! };
    },
    /** 0n when the member has no active commitment on this offer. */
    activeCommitment: (offerId: bigint, member: Address) =>
      client.readContract({ ...treasury, functionName: "activeCommitment", args: [offerId, member] }),
    async agreement(agreementId: Hex) {
      const a = await client.readContract({ ...escrow, functionName: "getAgreement", args: [agreementId] });
      return { ...a, status: AGREEMENT_STATUS[a.status]! };
    },
    /** `null` when nobody has proposed one. */
    async settlementProposal(agreementId: Hex) {
      const p = await client.readContract({ ...escrow, functionName: "getSettlementProposal", args: [agreementId] });
      return p.by === zeroAddress ? null : p;
    },
    disputeFee: () => client.readContract({ ...escrow, functionName: "disputeFee" }),
  };
}
