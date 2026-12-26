// The money side of the demo: one normal and one disputed booking. Lab reports here are random bytes, not health data.
// `bun run chain:journey` runs it against a running local chain.
import { createWalletClient, erc20Abi, formatUnits, http, parseEventLogs, toHex, type Account, type Hex, type PublicClient } from "viem";
import { FEE_BPS, LOCAL_CHAIN_ID, RULINGS, chainReads, chains, createChainClient, getDeployment, isSimulatedCourt, labActions, longevityTreasuryAbi, memberIntents, mockKlerosAbi, newAgreementId, newSalt, saltedCommitment, waitForSuccess, type SupportedChainId, type Terms, type TxIntent } from "../index.ts";
import { localAccounts } from "./local-chain.ts";

const TIERS = { tierMinCounts: [1, 5, 10], tierPrices: [1_500000n, 1_300000n, 1_100000n] };
const TOP = TIERS.tierPrices[0]!;
// Seconds after the offer is created. Short, so scripted members get their reservations back soon.
const UNCOMMIT_BY = 300n;
const CLOSES_AT = 600n;
const BOOK_BY = 900n;

export type JourneyOptions = {
  chainId: SupportedChainId;
  rpcUrl?: string;
  lab: Account;
  /** Five wallets. The first one is the demo member; the other four are scripted, not real users. */
  members: Account[];
  log?: (line: string) => void;
};

export function journey({ chainId, rpcUrl, lab, members, log = console.log }: JourneyOptions) {
  const chain = chains[chainId];
  const client: PublicClient = createChainClient(chainId, rpcUrl);
  const wallet = (account: Account) => createWalletClient({ account, chain, transport: http(rpcUrl) });
  const reads = chainReads(client, chainId);
  const intents = memberIntents(chainId);
  const labDo = labActions(client, wallet(lab));
  const alice = members[0]!;

  /** Stands in for the member's browser wallet. */
  async function send(member: Account, intent: TxIntent) {
    const hash = await wallet(member).sendTransaction({ to: intent.to, data: intent.data, value: BigInt(intent.value) });
    const receipt = await waitForSuccess(client, hash, intent.summary);
    log(`  ${intent.summary}  ${hash}`);
    return receipt;
  }

  /** Frees what earlier runs reserved but never booked, once those offers failed or their booking deadline passed. */
  async function reclaim(member: Account) {
    const { timestamp } = await client.getBlock();
    for (let offerId = await reads.offerCount(); offerId > 0n; offerId--) {
      const commitmentId = await reads.activeCommitment(offerId, member.address);
      if (!commitmentId) continue;
      let offer = await reads.offer(offerId);
      if (offer.status === "Open" && timestamp >= offer.input.closesAt) {
        await send(member, intents.closeOffer(offerId));
        offer = await reads.offer(offerId);
      }
      if (offer.status === "Failed" || (offer.status === "Active" && timestamp > offer.input.bookBy)) {
        await send(member, intents.releaseCommitment(commitmentId));
      }
    }
  }

  /**
   * Reuses old reservations first, then deposits only what is missing. Scripted members never spend, so they can repeat
   * a run once BOOK_BY has passed. The demo member really pays each time and needs new test USDC eventually.
   */
  async function commit(member: Account, offerId: bigint) {
    let { available } = await reads.balances(member.address);
    if (available < TOP) {
      await reclaim(member);
      ({ available } = await reads.balances(member.address));
    }
    if (available < TOP) {
      const missing = TOP - available;
      const wallet = await client.readContract({ address: getDeployment(chainId).usdc, abi: erc20Abi, functionName: "balanceOf", args: [member.address] });
      if (wallet < missing) {
        throw new Error(`${member.address} needs ${formatUnits(missing - wallet, 6)} more test USDC. Reservations from the last run come back ${BOOK_BY / 60n} minutes after it started.`);
      }
      await send(member, intents.approveDeposit(missing));
      await send(member, intents.deposit(missing));
    }
    const { input } = await reads.offer(offerId);
    const receipt = await send(member, intents.commit(offerId, TOP, input.uncommitBy));
    return parseEventLogs({ abi: longevityTreasuryAbi, logs: receipt.logs, eventName: "Committed" })[0]!.args.commitmentId;
  }

  async function createOffer(minCommitments: number) {
    const { timestamp } = await client.getBlock();
    const { offerId } = await labDo.createOffer({
      ...TIERS, minCommitments, capacity: 20, uncommitBy: timestamp + UNCOMMIT_BY, closesAt: timestamp + CLOSES_AT, bookBy: timestamp + BOOK_BY, serviceRef: newSalt(),
    });
    return offerId;
  }

  /** Quote, open, start and submit evidence. Leaves the agreement in EvidenceSubmitted. */
  async function deliver(commitmentId: bigint, price: bigint) {
    const { timestamp } = await client.getBlock();
    const terms: Terms = {
      agreementId: newAgreementId(), member: alice.address, provider: lab.address, commitmentId, price, feeBps: FEE_BPS,
      quoteExpiry: timestamp + 900n, cancelBy: timestamp + 1800n, deliverBy: timestamp + 86400n, reviewWindow: 3600,
      termsCommitment: saltedCommitment(newSalt(), newSalt()),
    };
    await send(alice, intents.open(terms, await labDo.signTerms(terms)));
    await labDo.start(terms.agreementId);
    const syntheticReportDigest = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const evidenceCommitment = saltedCommitment(newSalt(), syntheticReportDigest);
    await labDo.submitEvidence(terms.agreementId, evidenceCommitment);
    log("  Lab started and submitted evidence");
    return { terms, evidenceCommitment };
  }

  return {
    reads,
    client,
    intents,
    labDo,
    send,
    createOffer,
    commit,
    deliver,
    async normal() {
      log("Normal journey");
      const offerId = await createOffer(5);
      const ids = [];
      for (const member of members) ids.push(await commit(member, offerId));
      await labDo.closeOffer(offerId);
      const { groupPrice, count } = await reads.offer(offerId);
      log(`  ${count} commitments (4 scripted), group price ${groupPrice}`);
      const { terms } = await deliver(ids[0]!, groupPrice);
      await send(alice, intents.accept(terms.agreementId));
      return { offerId, agreementId: terms.agreementId, groupPrice };
    },
    async disputed() {
      log(`Disputed journey${isSimulatedCourt(chainId) ? " (simulated court)" : " (real Kleros court)"}`);
      const offerId = await createOffer(1);
      const commitmentId = await commit(alice, offerId);
      await labDo.closeOffer(offerId);
      const { terms, evidenceCommitment } = await deliver(commitmentId, TOP);
      const fee = await reads.disputeFee();
      await send(alice, intents.dispute({ agreementId: terms.agreementId, reason: "incomplete", deliverBy: terms.deliverBy, evidenceCommitment }, fee));
      const { disputeId } = await reads.agreement(terms.agreementId);
      log(`  Dispute ${disputeId} is open`);
      return { agreementId: terms.agreementId, disputeId };
    },
    /** Local chain only. On testnet the ruling comes from Kleros jurors. */
    async simulateRuling(disputeId: bigint, ruling: 0 | 1 | 2 | 3) {
      if (!isSimulatedCourt(chainId)) throw new Error("Rulings are never simulated on the real court");
      const hash = await wallet(localAccounts.deployer).writeContract({
        address: getDeployment(chainId).kleros, abi: mockKlerosAbi, functionName: "giveRuling", args: [disputeId, BigInt(ruling)],
      });
      await waitForSuccess(client, hash);
      log(`  Simulated ruling: ${RULINGS[ruling]}`);
    },
  };
}

if (import.meta.main) {
  const j = journey({ chainId: LOCAL_CHAIN_ID, rpcUrl: "http://127.0.0.1:8545", lab: localAccounts.lab, members: localAccounts.members });
  const normal = await j.normal();
  console.log(`  ${(await j.reads.agreement(normal.agreementId)).status}`);
  const disputed = await j.disputed();
  await j.simulateRuling(disputed.disputeId, 1);
  console.log(`  ${(await j.reads.agreement(disputed.agreementId)).status}`);
}
