// Everything the web app needs from the escrow. It talks to the chain directly, with no server of ours in between.
// It holds no keys: it prepares transactions that the member signs in their own wallet.
import {
  chainReads, createChainClient, disputeEvidence, getDeployment, isSimulatedCourt, longevityTreasuryAbi, memberIntents, readEvents, serviceEscrowAbi,
  type DisputeEvidence, type DisputeReason, type SupportedChainId, type TxIntent,
} from "@plc/protocol/chain";
import { BaseError, decodeErrorResult, getAddress, isAddress, type Address, type Hex } from "viem";
import { checkPass } from "./pass.ts";
import { ticketProblems, zBytes32, type Ticket } from "./ticket.ts";

const MAX_RANGE = 10_000n;
const MIN_REVIEW_SECONDS = 3600;
const abi = [...serviceEscrowAbi, ...longevityTreasuryAbi] as const;

/** `dispute` needs a reason. `refund` is for a lab that missed its delivery deadline. */
export type ActionRequest = { action: "accept" | "cancel" | "refund" } | { action: "dispute"; reason: DisputeReason; tests?: DisputeEvidence["tests"] };
export type ActionName = ActionRequest["action"];

/** Safe to show to the user. Other errors mean the chain could not be reached. */
export class TrustError extends Error {}

const revertData = (error: unknown) => error instanceof BaseError
  ? (error.walk((e) => typeof (e as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data : undefined;

export function createTrust({ chainId, rpcUrl, now = () => Math.floor(Date.now() / 1000) }: { chainId: SupportedChainId; rpcUrl?: string; now?: () => number }) {
  const client = createChainClient(chainId, rpcUrl);
  const deployment = getDeployment(chainId);
  const domain = { chainId, escrow: deployment.escrow };
  const reads = chainReads(client, chainId);
  const intents = memberIntents(chainId);
  const simulatedCourt = isSimulatedCourt(chainId);

  /** Tries the transaction first, so the member never pays gas for one that must fail. */
  async function checked(member: Address, intent: TxIntent) {
    try {
      await client.call({ account: member, to: intent.to, data: intent.data, value: BigInt(intent.value) });
    } catch (error) {
      const data = revertData(error);
      if (!data || data === "0x") throw error;
      let name = "unknown reason";
      try { name = decodeErrorResult({ abi, data }).errorName; } catch { /* not one of our contracts' errors */ }
      throw new TrustError(`The contract would refuse this: ${name}`);
    }
    return intent;
  }

  async function getAgreement(id: string) {
    const agreementId = zBytes32.parse(id);
    const { provider: lab, ...a } = await reads.agreement(agreementId);
    if (a.status === "None") throw new TrustError("No such agreement on chain. It appears after the member pays");
    const time = BigInt(now());
    const actions: ActionName[] = a.status === "EvidenceSubmitted" ? ["accept", ...(time <= a.reviewEndsAt ? ["dispute" as const] : [])]
      : a.status === "Funded" && time <= a.cancelBy ? ["cancel"]
      : (a.status === "Funded" || a.status === "InProgress") && time > a.deliverBy ? ["refund"] : [];
    const wentToCourt = a.status === "Disputed" || a.disputeId !== 0n;
    return {
      ...a, agreementId, lab, actions,
      /** Label the case as simulated when `simulatedCourt` is true. */
      dispute: wentToCourt ? { id: a.disputeId, simulatedCourt, url: simulatedCourt ? null : `https://v2-testnet.kleros.builders/#/cases/${a.disputeId}/overview` } : null,
    };
  }

  // Which bookings and disputes each lab has. Built from public events, and remembered until the page reloads.
  const byLab = new Map<Address, Hex[]>();
  const disputed = new Set<Hex>();
  let next = BigInt(deployment.deployBlock);
  let syncing: Promise<void> | undefined;
  const sync = () => syncing ??= (async () => {
    const head = await client.getBlockNumber();
    while (next <= head) {
      const to = head - next >= MAX_RANGE ? next + MAX_RANGE - 1n : head;
      for (const e of await readEvents(client, chainId, next, to)) {
        if (e.eventName === "AgreementOpened") byLab.set(e.args.provider, [...byLab.get(e.args.provider) ?? [], e.args.agreementId]);
        if (e.eventName === "DisputeOpened") disputed.add(e.args.agreementId);
      }
      next = to + 1n;
    }
  })().finally(() => { syncing = undefined; });

  return {
    /** Checks the ticket, then prepares the transaction that pays it into escrow. */
    async prepareOpen(ticket: Ticket): Promise<TxIntent> {
      const problems = await ticketProblems(domain, ticket);
      if (problems.length) throw new TrustError(problems.join(". "));
      if (ticket.terms.reviewWindow < MIN_REVIEW_SECONDS) throw new TrustError("The review window is too short");
      return checked(ticket.terms.member, intents.open(ticket.terms, ticket.labSignature));
    },
    /** Status, deadlines, and in `actions` what the member can do now. */
    getAgreement,
    /** Prepares one of those actions. `publicEvidence` is what everyone will see in a dispute, forever. */
    async prepareAction(id: string, request: ActionRequest) {
      const a = await getAgreement(id);
      if (!a.actions.includes(request.action)) throw new TrustError(`Not possible now. Possible: ${a.actions.join(", ") || "nothing"}`);
      if (request.action === "dispute") {
        const evidence = { agreementId: a.agreementId, reason: request.reason, tests: request.tests, deliverBy: a.deliverBy, evidenceCommitment: a.evidenceCommitment };
        const publicEvidence = JSON.parse(disputeEvidence(evidence)) as { name: string; description: string };
        return { transaction: await checked(a.member, intents.dispute(evidence, await reads.disputeFee())), publicEvidence };
      }
      const make = { accept: intents.accept, cancel: intents.cancel, refund: intents.refundExpired }[request.action];
      return { transaction: await checked(a.member, make(a.agreementId)) };
    },
    /** Plain counts from the chain, not a rating: a lab could still book with itself. The first call takes a few seconds. */
    async getLabRecord(address: string) {
      if (!isAddress(address)) throw new TrustError("Not an address");
      const lab = getAddress(address);
      await sync();
      const ids = byLab.get(lab) ?? [];
      const list = await Promise.all(ids.map(async (id) => ({ status: (await reads.agreement(id)).status, court: disputed.has(id) })));
      const count = (test: (s: typeof list[number]) => boolean) => list.filter(test).length;
      return {
        lab, bookings: ids.length, paid: count((s) => s.status === "Settled"), disputes: count((s) => s.court), openDisputes: count((s) => s.status === "Disputed"),
        refundedAfterDispute: count((s) => s.court && s.status === "Refunded"), splitAfterDispute: count((s) => s.court && s.status === "SplitSettlement"), simulatedCourt,
      };
    },
    /** What the lab runs on a scanned QR link. `lab` is the scanning lab's own wallet. */
    checkPass: (url: string, lab: Address) => checkPass(url, { domain, reads, lab, now: now() }),
  };
}
