// A small wallet that belongs to the agent, not to the user. The user fills it once, and the agent can never spend more than that.
// The key stays in this browser, unencrypted. That is acceptable for test money only.
import Dexie, { type EntityTable } from 'dexie';
import { encodeFunctionData, erc20Abi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { getDeployment, memberIntents, serviceEscrowAbi, waitForSuccess } from '@plc/protocol/chain';
import type { NetworkView } from '@bios/backend/network';
import { agreementOf, balances, confirmGroup, holdsPlace, pay, publishOffer, reclaim, reserve, type Booking } from './escrow';
import { chainId, client, connect, send } from './wallet';

type Offer = NetworkView['campaigns'][number]['offered'][number];
type Slot = Pick<NetworkView['campaigns'][number], 'region' | 'window'>;
/**
 * `limit` is the most the agent may pay for one booking, in stored price units. `owner` gets the money back.
 * `empty` means that everything went back, so another wallet may fill the agent next time.
 * `approved` holds what the member approved in the chat for one place and time. It replaces `limit` for that request only.
 */
export type AgentWallet = { id: number; key: Hex; address: Address; owner: Address; limit: number; on: boolean; empty?: boolean; approved?: Record<string, { limit: number; until: number }> };
type Caps = Pick<AgentWallet, 'limit' | 'approved'>;
const slotKey = ({ region, window }: Slot) => `${region}/${window}`;
const capFor = (wallet: Caps, slot: Slot, now: number) => {
  const approved = wallet.approved?.[slotKey(slot)];
  return approved && approved.until > now ? approved.limit : wallet.limit;
};

class AgentStore extends Dexie {
  wallets!: EntityTable<AgentWallet, 'id'>;
  constructor(account: string) {
    super(`bios-agent-${encodeURIComponent(account)}`);
    this.version(1).stores({ wallets: 'id' });
  }
}
const stores = new Map<string, AgentStore>();
export function agentStore(account: string) {
  if (!stores.has(account)) stores.set(account, new AgentStore(account));
  return stores.get(account)!.wallets;
}

/** The agent and the buttons take turns, so one place is never reserved twice. */
export const agentLock = (account: string) => `bios-agent/${account}`;

/** Saves the cap of one chat approval, or removes it when the member joins by hand and the general limit applies again. */
export async function approveSlot(account: string, slot: Slot, limit?: number) {
  const store = agentStore(account);
  const wallet = await store.get(chainId);
  if (!wallet) return;
  const { [slotKey(slot)]: _old, ...others } = wallet.approved ?? {};
  // A group stays open for at most seven days.
  await store.update(chainId, { approved: limit === undefined ? others : { ...others, [slotKey(slot)]: { limit, until: Date.now() + 7 * 86_400_000 } } });
}

/** True when the agent already holds a place on chain, even if the server never heard of it. */
export async function agentHolds(account: string, offer: Offer) {
  const wallet = await agentStore(account).get(chainId);
  return Boolean(wallet && await holdsPlace(offer, wallet.address));
}

export type Task = { kind: 'publish' | 'reserve' | 'confirm'; offer: Offer; text: string } | { kind: 'pay'; booking: Booking; text: string };

/** What the agent does next, or nothing. Fixed code decides this, not the model. */
export function nextTask(data: NetworkView, provider: boolean, wallet: Pick<AgentWallet, 'address'> & Caps, paid: ReadonlySet<string>, now: number): Task | undefined {
  const own = (address?: string) => address?.toLowerCase() === wallet.address.toLowerCase();
  if (!data.agent?.active) return;
  for (const campaign of data.campaigns) {
    if (campaign.closesAt <= now) continue;
    const open = campaign.offered.filter(offer => offer.deadline > now);
    if (provider) {
      const { policy } = data;
      const unpublished = open.find(offer => !offer.chain && policy && offer.price >= policy.minimum);
      if (unpublished) return { kind: 'publish', offer: unpublished, text: 'Publishing the agreed price' };
      const full = open.find(offer => own(offer.chain?.lab) && offer.committed > 0 && offer.committed + offer.confirmed >= offer.threshold);
      if (full) return { kind: 'confirm', offer: full, text: 'Closing the group and signing the tickets' };
    } else if (campaign.mine?.status === 'Interested') {
      const { budget } = campaign.mine;
      const offer = open.filter(item => item.chain && item.price <= Math.min(budget, capFor(wallet, campaign, now))).sort((a, b) => a.price - b.price)[0];
      if (offer) return { kind: 'reserve', offer, text: `Reserving your place at ${offer.providerName}` };
    }
  }
  if (provider) return;
  // The limit was checked when this place was reserved. Lowering it later must not leave a reserved booking unpaid.
  const booking = data.tickets.find(item => item.status === 'Booked' && own(item.escrow?.wallet) && !paid.has(item.id));
  return booking && { kind: 'pay', booking, text: `Paying ${booking.providerName} into escrow` };
}

/** Waits longer after each failure in a row, so a step that cannot succeed does not keep using up fees. */
export const retryDelay = (failures: number) => Math.min(15_000 * 2 ** Math.max(0, failures - 1), 240_000);

const usdc = (price: number) => `${price / 100_000} USDC`;

/** Why the agent is not acting, and what the user can do about it. `spendable` is what it holds, in USDC units. */
export function waitingFor(data: NetworkView, provider: boolean, wallet: Pick<AgentWallet, 'address' | 'on'> & Caps, spendable: bigint | undefined, now: number) {
  const watching = 'On. Watching for the next step while BIOS is open.';
  if (!data.agent?.active) return 'Waiting. Connect to the network first.';
  const task = nextTask(data, provider, wallet, new Set(), now);
  // Payments are left out: only the chain knows whether a booking is already paid.
  if (!wallet.on) return task && task.kind !== 'pay' ? `Paused. Press Resume to continue. Next: ${task.text}.` : 'Paused';
  const own = (address?: string) => address?.toLowerCase() === wallet.address.toLowerCase();
  for (const campaign of data.campaigns) {
    const { closesAt, offered, mine, dealing } = campaign;
    if (closesAt <= now) continue;
    const cap = capFor(wallet, campaign, now);
    const offer = offered.filter(item => item.deadline > now).sort((x, y) => x.price - y.price)[0];
    if (provider) {
      if (!offer?.chain || offer.confirmed) continue;
      if (!own(offer.chain.lab)) return 'On, but this price was published from another wallet. Confirm the bookings yourself.';
      if (offer.committed < offer.threshold) return `On. The price is published. ${offer.committed} of ${offer.threshold} members have reserved.`;
    } else if (mine?.status === 'Committed') {
      return own(mine.payment?.wallet) ? 'On. Your place is reserved. Waiting for the group and the lab.' : 'On, but you reserved with your own wallet, so your agent will not pay for this booking.';
    } else if (mine?.status === 'Interested') {
      if (!offer) return dealing ? 'On. The agents are bargaining.' : 'On. Waiting for more members or a lab with a group price.';
      if (offer.price > mine.budget) return `Stopped: the price is ${usdc(offer.price)}, above your budget of ${usdc(mine.budget)}. Cancel and join again with a higher budget.`;
      if (offer.price > cap) return `Stopped: the price is ${usdc(offer.price)}, but your agent may pay at most ${usdc(cap)}. Press Pause, then Set up agent to raise it.`;
      if (spendable !== undefined && spendable < BigInt(offer.price) * 10n) return `Stopped: the price is ${usdc(offer.price)}, but your agent does not have enough left. Press Pause, then Set up agent to add money.`;
      if (!offer.chain) return `On. Waiting for ${offer.providerName} to publish the price.`;
    }
  }
  return watching;
}

/** Every step checks the chain first, so running one again after a failure does not pay twice. */
export async function perform(task: Task, wallet: AgentWallet, account: string, step: (text: string) => void) {
  if (task.kind === 'pay') { await pay(task.booking, account); return; }
  const base = { offer: task.offer.id, consent: true } as const;
  if (task.kind === 'publish') return { type: 'publish', ...base, ...await publishOffer(task.offer, wallet.address) } as const;
  if (task.kind === 'reserve') return { type: 'approve', ...base, ...await reserve(task.offer, account, step, wallet.address) } as const;
  return { type: 'confirm', ...base, tickets: await confirmGroup(task.offer, task.offer.providerName, step) } as const;
}

/** Enough test ETH for about ten transactions, and for a member also the fee to open one dispute. */
async function ethNeeded(provider: boolean) {
  const [gasPrice, fee] = await Promise.all([
    client.getGasPrice(),
    provider ? 0n : client.readContract({ address: getDeployment(chainId).escrow, abi: serviceEscrowAbi, functionName: 'disputeFee' }),
  ]);
  return gasPrice * 3n * 3_000_000n + fee;
}

const transfer = (to: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] });

/** The user's wallet sends test ETH for fees, and for a member the test USDC to spend. Then the agent starts. */
export async function fundAgent(account: string, provider: boolean, usdc: bigint, limit: number, step: (text: string) => void) {
  const store = agentStore(account);
  const earlier = await store.get(chainId);
  const signer = await connect(earlier?.empty ? undefined : earlier?.owner); // money must go back to the wallet it came from
  const key = earlier?.key ?? generatePrivateKey();
  const wallet: AgentWallet = { ...earlier, id: chainId, key, address: privateKeyToAccount(key).address, owner: signer.account.address, limit, on: false, empty: false };
  const [has, needs, held] = await Promise.all([client.getBalance({ address: wallet.address }), ethNeeded(provider), balances(signer.account.address)]);
  if (held.wallet < usdc) throw new Error('Your wallet does not have that much test USDC.');
  await store.put(wallet); // saved before any money moves, so the money can always come back
  let sent = Boolean(earlier);
  const parts = [...(has < needs ? ['eth'] : []), ...(usdc > 0n ? ['usdc'] : [])];
  for (const [index, part] of parts.entries()) {
    step(`${index + 1} of ${parts.length}: send ${part === 'eth' ? 'test ETH for fees' : 'test USDC'} to your agent`);
    const hash = await signer.sendTransaction(part === 'eth' ? { to: wallet.address, value: needs - has }
      : { to: getDeployment(chainId).usdc, data: transfer(wallet.address, usdc) }).catch(async error => {
      // Rejected before anything moved: forget this wallet, so another one can set up the agent.
      if (!sent && /reject|denied/i.test(String(error?.message))) await store.delete(chainId);
      throw error;
    });
    sent = true;
    await waitForSuccess(client, hash, 'Fund the agent');
  }
  await store.update(chainId, { on: true });
}

/** Sends everything that is not in a booking back to the wallet it came from. An open booking keeps the test ETH, because a dispute costs a fee. */
export async function emptyAgent(account: string, bookings: Booking[]) {
  const store = agentStore(account);
  const wallet = await store.get(chainId);
  if (!wallet) return;
  await store.update(chainId, { on: false });
  const signer = await connect(wallet.address);
  if ((await balances(wallet.address)).reserved) await reclaim(wallet.address);
  const { available } = await balances(wallet.address);
  if (available) await send(signer, memberIntents(chainId).withdraw(available));
  const { wallet: usdc } = await balances(wallet.address);
  if (usdc) await waitForSuccess(client, await signer.sendTransaction({ to: getDeployment(chainId).usdc, data: transfer(wallet.owner, usdc) }), 'Return test USDC');
  const own = bookings.filter(item => item.escrow?.wallet.toLowerCase() === wallet.address.toLowerCase());
  // `null` is signed but not paid yet. A refund after a dispute also comes back to the agent, which then needs fees.
  const open = (await balances(wallet.address)).reserved > 0n
    || (await Promise.all(own.map(agreementOf))).some(item => !item || ['Funded', 'InProgress', 'EvidenceSubmitted', 'Disputed'].includes(item.status));
  if (open) return 'The money is back in your wallet. A little test ETH stays with your agent, so it can still cancel or open a dispute for your booking.';
  const [eth, gas, price] = await Promise.all([client.getBalance({ address: wallet.address }), client.estimateGas({ account: wallet.address, to: wallet.owner, value: 1n }), client.getGasPrice()]);
  const keep = gas * price * 3n;
  if (eth > keep) await waitForSuccess(client, await signer.sendTransaction({ to: wallet.owner, value: eth - keep }), 'Return test ETH');
  await store.update(chainId, { empty: true });
  return 'The money is back in your wallet.';
}
