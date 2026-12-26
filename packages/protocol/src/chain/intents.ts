import { encodeFunctionData, erc20Abi, formatUnits, type Address, type Hex } from "viem";
import { longevityTreasuryAbi, serviceEscrowAbi } from "./abi/index.ts";
import { getDeployment, isSimulatedCourt } from "./deployments.ts";
import type { Terms } from "./terms.ts";

/**
 * An unsigned transaction for the member's own wallet. Nothing in this package accepts a member key.
 * `value` is wei as a decimal string, so the intent survives JSON.
 */
export type TxIntent = { chainId: number; to: Address; data: Hex; value: string; summary: string };

export const DISPUTE_REASONS = ["not_delivered", "late", "incomplete", "wrong_service"] as const;
export type DisputeReason = (typeof DISPUTE_REASONS)[number];

const usdc = (amount: bigint) => `${formatUnits(amount, 6)} test USDC`;

const utc = (seconds: bigint) => `${new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

function duration(seconds: number) {
  const units = [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]] as const;
  const [name, size] = units.find(([, size]) => seconds % size === 0)!;
  const n = seconds / size;
  return `${n} ${name}${n === 1 ? "" : "s"}`;
}

/** Everything the member must know before locking money (SPEC section 7). */
function openSummary(t: Terms, court: string) {
  const canCancel = t.cancelBy > BigInt(Math.floor(Date.now() / 1000));
  return [
    `Accept the lab's terms and lock ${usdc(t.price)}`,
    `The lab pays the ${t.feeBps / 100}% platform fee`,
    canCancel ? `You can cancel for a full refund until ${utc(t.cancelBy)}, unless the lab has started` : "You cannot cancel after this",
    `The lab must submit delivery evidence by ${utc(t.deliverBy)}, or you can claim a full refund`,
    `After that evidence you have ${duration(t.reviewWindow)} to dispute, or the lab can be paid`,
    `Disputes go to ${court}, and you pay the dispute fee`,
  ].join(". ");
}

/** Public forever. Fixed fields only: no free text, service name or result can get in. */
export function disputeEvidence(e: { agreementId: Hex; reason: DisputeReason; deliverBy: bigint; evidenceCommitment: Hex }): string {
  if (!DISPUTE_REASONS.includes(e.reason)) throw new Error("Unknown dispute reason");
  for (const hex of [e.agreementId, e.evidenceCommitment]) {
    if (!/^0x[0-9a-f]{64}$/i.test(hex)) throw new Error("Expected a 32-byte hex value");
  }
  return JSON.stringify({
    name: "Member dispute",
    description: [
      `Agreement: ${e.agreementId}`,
      `Reason code: ${e.reason}`,
      `Delivery deadline (unix): ${BigInt(e.deliverBy)}`,
      `Provider evidence commitment: ${e.evidenceCommitment}`,
    ].join("\n"),
  });
}

/** Member transactions for one chain. */
export function memberIntents(chainId: number) {
  const d = getDeployment(chainId);
  const court = isSimulatedCourt(chainId) ? "a simulated court (not real Kleros)" : "the Kleros testnet court";
  const intent = (to: Address, data: Hex, summary: string, value = 0n): TxIntent => ({ chainId, to, data, value: value.toString(), summary });
  const treasury = (data: Hex, summary: string) => intent(d.treasury, data, summary);
  const escrow = (data: Hex, summary: string, value?: bigint) => intent(d.escrow, data, summary, value);

  return {
    /** Needed before `deposit`. Allows exactly this amount, never unlimited. */
    approveDeposit: (amount: bigint) =>
      intent(d.usdc, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [d.treasury, amount] }), `Allow the treasury to take ${usdc(amount)} for your deposit`),
    deposit: (amount: bigint) =>
      treasury(encodeFunctionData({ abi: longevityTreasuryAbi, functionName: "deposit", args: [amount] }), `Deposit ${usdc(amount)} into your own treasury balance`),
    withdraw: (amount: bigint) =>
      treasury(encodeFunctionData({ abi: longevityTreasuryAbi, functionName: "withdraw", args: [amount] }), `Withdraw ${usdc(amount)} to your wallet`),
    commit: (offerId: bigint, reserve: bigint) =>
      treasury(encodeFunctionData({ abi: longevityTreasuryAbi, functionName: "commit", args: [offerId] }), `Reserve ${usdc(reserve)} for offer ${offerId}. Anything above the final group price comes back to your balance`),
    uncommit: (commitmentId: bigint) =>
      treasury(encodeFunctionData({ abi: longevityTreasuryAbi, functionName: "uncommit", args: [commitmentId] }), `Cancel commitment ${commitmentId} and free the reserved money`),
    /** Works for anyone once the offer's deadline has passed, so a lab that disappears cannot keep reservations locked. */
    closeOffer: (offerId: bigint) =>
      treasury(encodeFunctionData({ abi: longevityTreasuryAbi, functionName: "closeOffer", args: [offerId] }), `Close offer ${offerId} after its deadline. This fixes the group price, or fails the offer so reserved money can be returned`),
    releaseCommitment: (commitmentId: bigint) =>
      treasury(encodeFunctionData({ abi: longevityTreasuryAbi, functionName: "releaseCommitment", args: [commitmentId] }), `Return the money from unused commitment ${commitmentId}`),
    open: (terms: Terms, providerSig: Hex) =>
      escrow(encodeFunctionData({ abi: serviceEscrowAbi, functionName: "open", args: [terms, providerSig] }), openSummary(terms, court)),
    accept: (agreementId: Hex) =>
      escrow(encodeFunctionData({ abi: serviceEscrowAbi, functionName: "accept", args: [agreementId] }), "Confirm delivery and pay the lab"),
    cancel: (agreementId: Hex) =>
      escrow(encodeFunctionData({ abi: serviceEscrowAbi, functionName: "cancel", args: [agreementId] }), "Cancel before the deadline and get the full price back"),
    refundExpired: (agreementId: Hex) =>
      escrow(encodeFunctionData({ abi: serviceEscrowAbi, functionName: "refundExpired", args: [agreementId] }), "Claim a full refund: the lab missed the delivery deadline"),
    /** `fee` comes from `readDisputeFee`. It must be exact and is not returned, even if the member wins. */
    dispute: (evidence: Parameters<typeof disputeEvidence>[0], fee: bigint) =>
      escrow(
        encodeFunctionData({ abi: serviceEscrowAbi, functionName: "dispute", args: [evidence.agreementId, disputeEvidence(evidence)] }),
        `Open a public dispute in ${court}. Costs ${formatUnits(fee, 18)} test ETH, which is not returned`,
        fee,
      ),
  };
}
