// A real local chain with Noon's contracts, one lab and one member. Mock USDC and a mock court.
import { LOCAL_CHAIN_ID, getDeployment } from "@plc/protocol/chain";
import { mkdirSync } from "node:fs";
import { journey } from "../../protocol/src/chain/scripts/journey.ts";
import { localAccounts, startLocalChain } from "../../protocol/src/chain/scripts/local-chain.ts";
import { newTicket, type Details, type Ticket } from "../src/index.ts";

export const details: Details = { labName: "Lab 1 (synthetic)", service: "ตรวจน้ำตาล + HbA1c", items: ["glucose_fasting", "hba1c"] };

export async function localWorld(port: number) {
  mkdirSync(new URL("../../../contracts/deployments", import.meta.url), { recursive: true }); // missing on a fresh clone
  const chain = await startLocalChain(port);
  const { lab, members } = localAccounts;
  const member = members[0]!;
  const j = journey({ chainId: LOCAL_CHAIN_ID, rpcUrl: chain.rpcUrl, lab, members, log: () => {} });
  /** The member reserved money for a one-person offer, and the lab signed a ticket for it. Not paid yet. */
  async function ticket(price = 1_180_000n): Promise<Ticket> {
    const offerId = await j.createOffer(1);
    const commitmentId = await j.commit(member, offerId);
    await j.labDo.closeOffer(offerId);
    const { timestamp } = await j.client.getBlock();
    const draft = newTicket({
      member: member.address, provider: lab.address, commitmentId, price, quoteExpiry: timestamp + 900n, cancelBy: timestamp + 1800n, deliverBy: timestamp + 86_400n, reviewWindow: 3600,
    }, details);
    return { ...draft, labSignature: await j.labDo.signTerms(draft.terms) };
  }
  return { ...j, chain, lab, member, members, ticket, domain: { chainId: LOCAL_CHAIN_ID, escrow: getDeployment(LOCAL_CHAIN_ID).escrow } };
}
