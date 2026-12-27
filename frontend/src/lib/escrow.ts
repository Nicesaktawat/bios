// The booking journey on chain. Every step first looks at the chain, so pressing a button again after a rejected
// or interrupted request continues where it stopped instead of paying twice.
import { erc20Abi, formatUnits, isAddressEqual, parseEventLogs, type Address, type Hex } from 'viem';
import { chainReads, getDeployment, isSimulatedCourt, labActions, longevityTreasuryAbi, memberIntents, newSalt, type DisputeReason } from '@plc/protocol/chain';
import { checkReport, createTrust, newTicket, passUrl, readPass, sealReport, SealedReport, TrustError, type ActionRequest, type Ticket } from '@plc/trust';
import { service, type issueKinds, type NetworkView } from '@bios/backend/network';
import { newKeyPair, publicKeyOf, seal, unseal } from './envelope';
import { markerUnits, vault, type Marker } from './health';
import { chainId, client, connect, rpcUrl, send } from './wallet';

type Offer = NetworkView['campaigns'][number]['offered'][number];
export type Booking = NetworkView['tickets'][number];
type Escrow = NonNullable<Booking['escrow']>;

export const trust = createTrust({ chainId, rpcUrl });
export const simulatedCourt = isSimulatedCourt(chainId);
const reads = chainReads(client, chainId);
const intents = memberIntents(chainId);

const DAY = 86400;
const REVIEW_WINDOW = 3 * DAY;
const seconds = (ms: number) => Math.floor(ms / 1000);

/** Stored prices have 5 decimals and USDC has 6. */
export const toUsdc = (price: number) => BigInt(price) * 10n;
export const usdcText = (amount: bigint) => `${formatUnits(amount, 6)} test USDC`;

/** Unix seconds. The review window starts when the lab submits its evidence. */
export function deadlines(offer: Pick<Offer, 'deadline' | 'appointmentAt'>) {
  const closesAt = seconds(offer.deadline);
  const appointment = seconds(offer.appointmentAt);
  return { closesAt, uncommitBy: closesAt - DAY, bookBy: appointment, cancelBy: appointment - DAY, deliverBy: appointment + 3 * DAY };
}

export const disputeReason: Record<typeof issueKinds[number], DisputeReason> = {
  'Service incomplete': 'incomplete', 'Wrong service': 'wrong_service', 'Late delivery': 'late', 'Not delivered': 'not_delivered',
};

/** Where the money of one booking is, in a sentence for the chat. `None` means it is signed but not paid. */
export function bookingProgress(status: Agreement['status'], price: string, lab: string, when: string, hasReport = true) {
  if (status === 'EvidenceSubmitted' && !hasReport) return `${lab} recorded the delivery, but its report has not arrived here yet. ${price} is still in escrow.`;
  const text: Record<Agreement['status'], string> = {
    None: `${lab} signed your booking. Payment into escrow is next.`,
    Funded: `${price} is in escrow. Show your pass at ${lab}, ${when}.`,
    InProgress: `${lab} has started the service. ${price} stays in escrow until it delivers.`,
    EvidenceSubmitted: `${lab} sent its report. ${price} is still in escrow.`,
    Disputed: `Your dispute is open. ${price} stays locked until the jurors decide.`,
    Settled: `Finished. ${lab} received the payment.`,
    Refunded: `Refunded. ${price} is back in your BIOS balance.`,
    SplitSettlement: `Closed. The ${price} was split between you and ${lab}.`,
  };
  return text[status];
}

/** Jurors can see these counts too. A member may still open the case, but should know the risk first. */
export function disputeWarning(reason: DisputeReason, tests?: { ordered: number; delivered: number }) {
  if (!tests || tests.delivered < tests.ordered || (reason !== 'incomplete' && reason !== 'not_delivered')) return;
  return `You received all ${tests.ordered} of ${tests.ordered} tests, so the lab may win this case. You do not get the court fee back, whoever wins.`;
}

function escrowOf(booking: Booking): Escrow {
  if (!booking.escrow) throw new Error('This booking was made before escrow payments.');
  return booking.escrow;
}

async function memberKeys(account: string) {
  const { keys } = vault(account);
  const saved = await keys.get('tickets');
  if (saved) return saved.pair;
  await keys.add({ id: 'tickets', pair: await newKeyPair() }).catch(() => undefined); // another tab may have been faster
  return (await keys.get('tickets'))!.pair;
}

// ------------------------------------------------------------------ group offer

/** `from` names the agent's wallet. Without it the browser wallet signs. */
export async function publishOffer(offer: Offer, from?: string) {
  const signer = await connect(from);
  const wallet = signer.account.address;
  const key = `bios-offer/${chainId}/${offer.id}`;
  const saved = localStorage.getItem(key);
  if (saved) {
    const known = await reads.offer(BigInt(saved));
    if (isAddressEqual(known.provider, wallet)) return { chainOffer: saved, wallet };
  }
  const { closesAt, uncommitBy, bookBy } = deadlines(offer);
  const { offerId } = await labActions(client, signer).createOffer({
    tierMinCounts: [1], tierPrices: [toUsdc(offer.price)], minCommitments: offer.threshold, capacity: offer.capacity,
    uncommitBy: BigInt(uncommitBy), closesAt: BigInt(closesAt), bookBy: BigInt(bookBy), serviceRef: newSalt(),
  });
  localStorage.setItem(key, `${offerId}`);
  return { chainOffer: `${offerId}`, wallet };
}

/** The published contract offer must match what the member sees on screen. */
async function checkedOffer(offer: Offer) {
  if (!offer.chain) throw new Error('The lab has not published this offer yet.');
  const id = BigInt(offer.chain.id);
  const found = await reads.offer(id);
  const { input } = found;
  const times = deadlines(offer);
  if (found.status === 'None' || !isAddressEqual(found.provider, offer.chain.lab as Address)
    || input.tierPrices.length !== 1 || input.tierPrices[0] !== toUsdc(offer.price)
    || input.minCommitments !== offer.threshold || input.bookBy !== BigInt(times.bookBy) || input.closesAt !== BigInt(times.closesAt)) {
    throw new Error('The offer on chain does not match this one. Do not pay.');
  }
  return { id, ...found };
}

/** Deposits only what is missing, then reserves the group price in the member's own balance. */
export async function reserve(offer: Offer, account: string, step: (text: string) => void, from?: string) {
  const found = await checkedOffer(offer);
  const signer = await connect(from);
  const wallet = signer.account.address;
  const publicKey = await publicKeyOf(await memberKeys(account));
  const earlier = await reads.activeCommitment(found.id, wallet);
  if (earlier) return { wallet, commitment: `${earlier}`, publicKey };
  if (found.status !== 'Open') throw new Error('This group is already closed.');

  const price = toUsdc(offer.price);
  const { available } = await reads.balances(wallet);
  if (available < price) {
    const missing = price - available;
    const { usdc, treasury } = getDeployment(chainId);
    const token = { address: usdc, abi: erc20Abi } as const;
    const [held, allowance] = await Promise.all([
      client.readContract({ ...token, functionName: 'balanceOf', args: [wallet] }),
      client.readContract({ ...token, functionName: 'allowance', args: [wallet, treasury] }),
    ]);
    if (held < missing) throw new Error(`This wallet needs ${usdcText(missing - held)} more.`);
    if (allowance < missing) {
      step(`1 of 3: allow the treasury to take ${usdcText(missing)}`);
      await send(signer, intents.approveDeposit(missing));
    }
    step(`2 of 3: deposit ${usdcText(missing)} into your own balance`);
    await send(signer, intents.deposit(missing));
  }
  step(`3 of 3: reserve ${usdcText(price)} for this group`);
  const receipt = await send(signer, intents.commit(found.id, price, found.input.uncommitBy));
  const [event] = parseEventLogs({ abi: longevityTreasuryAbi, logs: receipt.logs, eventName: 'Committed' });
  return { wallet, commitment: `${event!.args.commitmentId}`, publicKey };
}

export const holdsPlace = async (offer: Offer, wallet: Address) => Boolean(offer.chain && await reads.activeCommitment(BigInt(offer.chain.id), wallet));

export async function unreserve(payment: { wallet: string; commitment: string }) {
  const id = BigInt(payment.commitment);
  if ((await reads.commitment(id)).status !== 'Reserved') return;
  await send(await connect(payment.wallet), intents.uncommit(id));
}

/** Closes the group on chain and signs one encrypted ticket per member. */
export async function confirmGroup(offer: Offer, labName: string, step: (text: string) => void) {
  const found = await checkedOffer(offer);
  for (const entry of offer.queue) {
    const commitment = await reads.commitment(BigInt(entry.commitment));
    if (commitment.status !== 'Reserved' || commitment.offerId !== found.id || !isAddressEqual(commitment.member, entry.wallet as Address)) {
      throw new Error('A member in this group has no valid reservation on chain. Nothing was signed.');
    }
  }
  const signer = await connect(offer.chain!.lab);
  const lab = labActions(client, signer);
  if (found.status === 'Open') {
    step('Close the group at the agreed price');
    await lab.closeOffer(found.id);
  } else if (found.status !== 'Active') throw new Error('This group did not reach its minimum. Members can take their money back.');

  const { bookBy, cancelBy, deliverBy } = deadlines(offer);
  const tickets = [];
  for (const [index, entry] of offer.queue.entries()) {
    step(`Sign ticket ${index + 1} of ${offer.queue.length}`);
    const draft = newTicket({
      member: entry.wallet as Address, provider: signer.account.address, commitmentId: BigInt(entry.commitment), price: toUsdc(offer.price),
      quoteExpiry: BigInt(bookBy), cancelBy: BigInt(cancelBy), deliverBy: BigInt(deliverBy), reviewWindow: REVIEW_WINDOW,
    }, { labName: labName.slice(0, 60), service: service.title, items: [...service.items] });
    const pass = passUrl('https://bios.invalid/', { ...draft, labSignature: await lab.signTerms(draft.terms) });
    tickets.push({ demand: entry.id, agreementId: draft.terms.agreementId, sealed: await seal(entry.publicKey, new URL(pass).hash) });
  }
  return tickets;
}

// --------------------------------------------------------------------- booking

/** `null` until the member has paid. */
export async function agreementOf(booking: Booking) {
  try { return await trust.getAgreement(escrowOf(booking).agreementId); }
  catch (error) {
    if (error instanceof TrustError) return null;
    throw error;
  }
}
export type Agreement = NonNullable<Awaited<ReturnType<typeof agreementOf>>>;

/** Decrypts the member's ticket and builds the link that the QR code carries. */
export async function openPass(booking: Booking, account: string): Promise<{ url: string; ticket: Ticket }> {
  const escrow = escrowOf(booking);
  const hash = await unseal(await memberKeys(account), escrow.ticket);
  const url = `${window.location.origin}/ticket/${booking.id}${hash}`;
  const ticket = readPass(url);
  const { terms } = ticket;
  if (terms.agreementId !== escrow.agreementId.toLowerCase() || terms.price !== toUsdc(booking.price)
    || !isAddressEqual(terms.member, escrow.wallet as Address) || !isAddressEqual(terms.provider, escrow.lab as Address)) {
    throw new Error('The lab signed different terms from this booking. Do not pay.');
  }
  return { url, ticket };
}

/** The agent pays without asking, so the tests and dates in the ticket must be the ones the member approved. */
export function asApproved({ terms, details }: Pick<Ticket, 'terms' | 'details'>, appointmentAt: number) {
  const { bookBy, cancelBy, deliverBy } = deadlines({ deadline: appointmentAt, appointmentAt });
  return details.service === service.title && details.items.join() === service.items.join() && terms.reviewWindow === REVIEW_WINDOW
    && terms.quoteExpiry === BigInt(bookBy) && terms.cancelBy === BigInt(cancelBy) && terms.deliverBy === BigInt(deliverBy);
}

export async function pay(booking: Booking, account: string) {
  if (await agreementOf(booking)) return;
  const { ticket } = await openPass(booking, account);
  if (!asApproved(ticket, booking.appointmentAt)) throw new Error('The lab signed other tests or dates than you approved. Nothing was paid.');
  const intent = await trust.prepareOpen(ticket);
  await send(await connect(ticket.terms.member), intent);
}

export const prepare = (booking: Booking, request: ActionRequest) => trust.prepareAction(escrowOf(booking).agreementId, request);

export async function act(booking: Booking, request: ActionRequest) {
  const { transaction } = await prepare(booking, request);
  await send(await connect(escrowOf(booking).wallet), transaction);
}

/** The member settles on chain first. If only the store update failed before, there is nothing left to sign. */
export async function acceptDelivery(booking: Booking) {
  if ((await agreementOf(booking))?.status === 'Settled') return;
  await act(booking, { action: 'accept' });
}

// ------------------------------------------------------------------------- lab

export async function checkScannedPass(url: string, booking: Booking) {
  const escrow = escrowOf(booking);
  const { problems, ticket } = await trust.checkPass(url, escrow.lab as Address);
  if (ticket.terms.agreementId !== escrow.agreementId.toLowerCase()) problems.push('This pass is for another booking');
  return problems;
}

async function asLab(booking: Booking) {
  const { lab, agreementId } = escrowOf(booking);
  return { lab: labActions(client, await connect(lab)), id: agreementId as Hex };
}

export async function startService(booking: Booking) {
  const { lab, id } = await asLab(booking);
  await lab.start(id);
}

export async function collectPayment(booking: Booking) {
  const { lab, id } = await asLab(booking);
  await lab.finalize(id);
}

const synthetic: Record<typeof service.items[number], number> = { Glucose: 96, HbA1c: 5.3, LDL: 104, HDL: 56, Creatinine: 0.9 };

/** Puts a salted commitment on chain and returns the report encrypted for the member. */
export async function deliverReport(booking: Booking, account: string, leaveOut?: typeof service.items[number]) {
  const escrow = escrowOf(booking);
  const { labDrafts } = vault(account);
  const agreement = await agreementOf(booking);
  if (agreement?.status === 'InProgress') {
    const { lab, id } = await asLab(booking);
    const { sealed, evidenceCommitment } = sealReport({
      agreementId: id, collectedAt: new Date().toISOString().slice(0, 10), synthetic: true,
      results: service.items.filter(item => item !== leaveOut).map(item => ({ item, value: synthetic[item], unit: markerUnits[item as Marker] })),
    });
    await labDrafts.put({ id: booking.id, sealed }); // saved first: without it the commitment on chain could never be opened
    await lab.submitEvidence(id, evidenceCommitment);
  } else if (agreement?.status !== 'EvidenceSubmitted') throw new Error('Start the service first.');
  const draft = await labDrafts.get(booking.id);
  if (!draft) throw new Error('This report was created in another browser. Send it from there.');
  return seal(escrow.publicKey, JSON.stringify(draft.sealed));
}

/** Decrypts the report and proves that it is the one the lab committed to on chain. */
export async function openReport(booking: Booking, account: string) {
  if (!booking.result) throw new Error('The lab has not sent a report yet.');
  const [agreement, { ticket }, text] = await Promise.all([
    agreementOf(booking), openPass(booking, account), memberKeys(account).then(pair => unseal(pair, booking.result!)),
  ]);
  if (!agreement) throw new Error('This booking is not in escrow.');
  const ordered = ticket.details.items;
  const { report, missing } = checkReport(SealedReport.parse(JSON.parse(text)), { agreementId: agreement.agreementId, evidenceCommitment: agreement.evidenceCommitment, ordered });
  return { report, missing, ordered: ordered.length, delivered: ordered.length - missing.length };
}

// --------------------------------------------------------------------- balance

/** `wallet` is still in the member's own wallet. `available` and `reserved` were deposited into BIOS. */
export async function balances(address: Address) {
  const [deposited, wallet] = await Promise.all([
    reads.balances(address),
    client.readContract({ address: getDeployment(chainId).usdc, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
  ]);
  return { ...deposited, wallet };
}

export async function withdrawAll() {
  const signer = await connect();
  const { available } = await reads.balances(signer.account.address);
  if (!available) throw new Error('There is nothing to withdraw.');
  await send(signer, intents.withdraw(available));
}

/** Frees reservations whose group failed or whose booking deadline passed. */
export async function reclaim(from?: string) {
  const signer = await connect(from);
  const wallet = signer.account.address;
  const { timestamp } = await client.getBlock();
  let freed = 0;
  for (let offerId = await reads.offerCount(); offerId > 0n; offerId--) {
    const commitment = await reads.activeCommitment(offerId, wallet);
    if (!commitment) continue;
    let offer = await reads.offer(offerId);
    if (offer.status === 'Open' && timestamp >= offer.input.closesAt) {
      await send(signer, intents.closeOffer(offerId));
      offer = await reads.offer(offerId);
    }
    if (offer.status !== 'Failed' && !(offer.status === 'Active' && timestamp > offer.input.bookBy)) continue;
    await send(signer, intents.releaseCommitment(commitment));
    freed++;
  }
  return freed;
}
