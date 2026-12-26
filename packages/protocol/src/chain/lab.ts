import { parseEventLogs, type Account, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from "viem";
import { longevityTreasuryAbi, serviceEscrowAbi } from "./abi/index.ts";
import { getDeployment } from "./deployments.ts";
import { termsDomain, termsTypes, type Terms } from "./terms.ts";

export type OfferInput = {
  tierMinCounts: number[];
  tierPrices: bigint[];
  minCommitments: number;
  capacity: number;
  closesAt: bigint;
  bookBy: bigint;
  /** Random id. Never a readable test name: it is public. */
  serviceRef: Hex;
};

export type Signer = WalletClient<Transport, Chain, Account>;

/** The lab's own transactions, signed with the lab's own key. Each call waits until it is mined. */
export function labActions(client: PublicClient, lab: Signer) {
  const d = getDeployment(lab.chain.id);
  const treasury = { address: d.treasury, abi: longevityTreasuryAbi } as const;
  const escrow = { address: d.escrow, abi: serviceEscrowAbi } as const;

  async function mined(hash: Hex) {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
    return receipt;
  }

  return {
    signTerms: (terms: Terms) =>
      lab.signTypedData({ domain: termsDomain(lab.chain.id, d.escrow), types: termsTypes, primaryType: "Terms", message: terms }),
    async createOffer(input: OfferInput) {
      const { request } = await client.simulateContract({ ...treasury, functionName: "createOffer", args: [input], account: lab.account });
      const receipt = await mined(await lab.writeContract(request));
      const [event] = parseEventLogs({ abi: longevityTreasuryAbi, logs: receipt.logs, eventName: "OfferCreated" });
      return { offerId: event!.args.offerId, hash: receipt.transactionHash };
    },
    async closeOffer(offerId: bigint) {
      const { request } = await client.simulateContract({ ...treasury, functionName: "closeOffer", args: [offerId], account: lab.account });
      return (await mined(await lab.writeContract(request))).transactionHash;
    },
    async start(agreementId: Hex) {
      const { request } = await client.simulateContract({ ...escrow, functionName: "start", args: [agreementId], account: lab.account });
      return (await mined(await lab.writeContract(request))).transactionHash;
    },
    /** Pass the output of `saltedCommitment`, never a plain hash of a report. */
    async submitEvidence(agreementId: Hex, evidenceCommitment: Hex) {
      const { request } = await client.simulateContract({ ...escrow, functionName: "submitEvidence", args: [agreementId, evidenceCommitment], account: lab.account });
      return (await mined(await lab.writeContract(request))).transactionHash;
    },
    /** Collects payment when the member stays silent. Works only after the review window. */
    async finalize(agreementId: Hex) {
      const { request } = await client.simulateContract({ ...escrow, functionName: "finalize", args: [agreementId], account: lab.account });
      return (await mined(await lab.writeContract(request))).transactionHash;
    },
    /** Voluntary full refund, any time before settlement or dispute. */
    async cancel(agreementId: Hex) {
      const { request } = await client.simulateContract({ ...escrow, functionName: "cancel", args: [agreementId], account: lab.account });
      return (await mined(await lab.writeContract(request))).transactionHash;
    },
  };
}
