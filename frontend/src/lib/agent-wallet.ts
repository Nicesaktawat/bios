// A small wallet that belongs to the agent, not to the user. The user fills it once, and the agent can never spend more than that.
// The key stays in this browser, unencrypted. That is acceptable for test money only.
import Dexie, { type EntityTable } from 'dexie';
import { encodeFunctionData, erc20Abi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { getDeployment, memberIntents, serviceEscrowAbi, waitForSuccess } from '@plc/protocol/chain';
import type { NetworkView } from '@bios/backend/network';
import { balances, confirmGroup, pay, publishOffer, reserve, type Booking } from './escrow';
import { chainId, client, connect, send } from './wallet';

type Offer = NetworkView['campaigns'][number]['offered'][number];
/** `limit` is the most the agent may pay for one booking, in stored price units. `owner` gets the money back. */
export type AgentWallet = { id: number; key: Hex; address: Address; owner: Address; limit: number; on: boolean };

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

export type Task = { kind: 'publish' | 'reserve' | 'confirm'; offer: Offer; text: string } | { kind: 'pay'; booking: Booking; text: string };

/** What the agent does next, or nothing. Fixed code decides this, not the model. */
export function nextTask(data: NetworkView, provider: boolean, wallet: Pick<AgentWallet, 'address' | 'limit'>, paid: ReadonlySet<string>, now: number): Task | undefined {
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
      const offer = open.filter(item => item.chain && item.price <= Math.min(budget, wallet.limit)).sort((a, b) => a.price - b.price)[0];
      if (offer) return { kind: 'reserve', offer, text: `Reserving your place at ${offer.providerName}` };
    }
  }
  if (provider) return;
  const booking = data.tickets.find(item => item.status === 'Booked' && own(item.escrow?.wallet) && item.price <= wallet.limit && !paid.has(item.id));
  return booking && { kind: 'pay', booking, text: `Paying ${booking.providerName} into escrow` };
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
  const signer = await connect();
  const earlier = await store.get(chainId);
  const key = earlier?.key ?? generatePrivateKey();
  const wallet: AgentWallet = { id: chainId, key, address: privateKeyToAccount(key).address, owner: signer.account.address, limit, on: false };
  await store.put(wallet); // saved before any money moves, so the money can always come back
  const [has, needs, held] = await Promise.all([client.getBalance({ address: wallet.address }), ethNeeded(provider), balances(signer.account.address)]);
  if (held.wallet < usdc) throw new Error('Your wallet does not have that much test USDC.');
  const parts = [...(has < needs ? ['eth'] : []), ...(usdc > 0n ? ['usdc'] : [])];
  for (const [index, part] of parts.entries()) {
    step(`${index + 1} of ${parts.length}: send ${part === 'eth' ? 'test ETH for fees' : 'test USDC'} to your agent`);
    const hash = part === 'eth' ? await signer.sendTransaction({ to: wallet.address, value: needs - has })
      : await signer.sendTransaction({ to: getDeployment(chainId).usdc, data: transfer(wallet.address, usdc) });
    await waitForSuccess(client, hash, 'Fund the agent');
  }
  await store.update(chainId, { on: true });
}

/** Sends everything that is not in a booking back to the wallet it came from. */
export async function emptyAgent(account: string) {
  const store = agentStore(account);
  const wallet = await store.get(chainId);
  if (!wallet) return;
  await store.update(chainId, { on: false });
  const signer = await connect(wallet.address);
  const { available } = await balances(wallet.address);
  if (available) await send(signer, memberIntents(chainId).withdraw(available));
  const { wallet: usdc } = await balances(wallet.address);
  if (usdc) await waitForSuccess(client, await signer.sendTransaction({ to: getDeployment(chainId).usdc, data: transfer(wallet.owner, usdc) }), 'Return test USDC');
  const [eth, gas, price] = await Promise.all([client.getBalance({ address: wallet.address }), client.estimateGas({ account: wallet.address, to: wallet.owner, value: 1n }), client.getGasPrice()]);
  const keep = gas * price * 3n;
  if (eth > keep) await waitForSuccess(client, await signer.sendTransaction({ to: wallet.owner, value: eth - keep }), 'Return test ETH');
}
