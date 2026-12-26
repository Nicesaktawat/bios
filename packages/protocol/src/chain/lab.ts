import { parseEventLogs, type Account, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from "viem";
import { longevityTreasuryAbi, serviceEscrowAbi } from "./abi/index.ts";
import { waitForSuccess, type SupportedChainId } from "./client.ts";
import { getDeployment } from "./deployments.ts";
import { termsDomain, termsTypes, type Terms } from "./terms.ts";

export type OfferInput = {
  tierMinCounts: number[];
  tierPrices: bigint[];
  minCommitments: number;
  capacity: number;
  /** Members cannot withdraw a commitment after this. At most `closesAt`. */
  uncommitBy: bigint;
  closesAt: bigint;
  bookBy: bigint;
  /** Random id. Never a readable test name: it is public. */
  serviceRef: Hex;
};

export type Signer = WalletClient<Transport, Chain, Account>;

/** The lab's own transactions, signed with the lab's own key. Each call waits until it is mined. */
export function labActions(client: PublicClient, lab: Signer) {
  const d = getDeployment(lab.chain.id as SupportedChainId);
  const treasury = { address: d.treasury, abi: longevityTreasuryAbi, account: lab.account } as const;
  const escrow = { address: d.escrow, abi: serviceEscrowAbi, account: lab.account } as const;

  /** Sends a call that was simulated first, so contract errors surface by name before any gas is spent. */
  async function send({ request }: { request: unknown }) {
    return waitForSuccess(client, await lab.writeContract(request as Parameters<typeof lab.writeContract>[0]));
  }
  const onAgreement = async (functionName: "start" | "cancel" | "finalize", agreementId: Hex) =>
    (await send(await client.simulateContract({ ...escrow, functionName, args: [agreementId] }))).transactionHash;
  const onSettlement = async (functionName: "proposeSettlement" | "acceptSettlement", agreementId: Hex, toMember: bigint) =>
    (await send(await client.simulateContract({ ...escrow, functionName, args: [agreementId, toMember] }))).transactionHash;

  return {
    signTerms: (terms: Terms) =>
      lab.signTypedData({ domain: termsDomain(lab.chain.id, d.escrow), types: termsTypes, primaryType: "Terms", message: terms }),
    async createOffer(input: OfferInput) {
      const receipt = await send(await client.simulateContract({ ...treasury, functionName: "createOffer", args: [input] }));
      const [event] = parseEventLogs({ abi: longevityTreasuryAbi, logs: receipt.logs, eventName: "OfferCreated" });
      return { offerId: event!.args.offerId, hash: receipt.transactionHash };
    },
    closeOffer: async (offerId: bigint) =>
      (await send(await client.simulateContract({ ...treasury, functionName: "closeOffer", args: [offerId] }))).transactionHash,
    start: (agreementId: Hex) => onAgreement("start", agreementId),
    /** Pass the output of `saltedCommitment`, never a plain hash of a report. */
    submitEvidence: async (agreementId: Hex, evidenceCommitment: Hex) =>
      (await send(await client.simulateContract({ ...escrow, functionName: "submitEvidence", args: [agreementId, evidenceCommitment] }))).transactionHash,
    /** Collects payment when the member stays silent. Works only after the review window. */
    finalize: (agreementId: Hex) => onAgreement("finalize", agreementId),
    /** Voluntary full refund, any time before settlement or dispute. */
    cancel: (agreementId: Hex) => onAgreement("cancel", agreementId),
    /** Offers the member a partial refund. The rest is paid to the lab, minus the platform fee, once the member accepts. */
    proposeSettlement: (agreementId: Hex, toMember: bigint) => onSettlement("proposeSettlement", agreementId, toMember),
    /** Accepts the member's proposal. `toMember` must match it exactly. */
    acceptSettlement: (agreementId: Hex, toMember: bigint) => onSettlement("acceptSettlement", agreementId, toMember),
  };
}
