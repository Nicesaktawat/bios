import { expect, test } from 'vitest';
import type { NetworkView } from '@bios/backend/network';
import { nextTask } from '../src/lib/agent-wallet';
import { withFeeRoom } from '../src/lib/wallet';

const address = '0xAbababababababababababababababababababab' as const;
const wallet = { address, limit: 20000 };
const now = 1000;
const offer = (over: object = {}) => ({ id: 'o', price: 12000, deadline: 2000, threshold: 2, committed: 0, confirmed: 0, providerName: 'Lab', chain: { id: '1', lab: address.toLowerCase() }, ...over });
const view = (offered: object[], over: object = {}) => ({ agent: { active: true }, policy: { minimum: 10000 }, tickets: [],
  campaigns: [{ closesAt: 2000, offered, mine: { status: 'Interested', budget: 15000 } }], ...over }) as unknown as NetworkView;
const member = (data: NetworkView, paid = new Set<string>()) => nextTask(data, false, wallet, paid, now)?.kind;
const lab = (data: NetworkView) => nextTask(data, true, wallet, new Set(), now)?.kind;

test('the member agent reserves only a published price inside the budget and the limit', () => {
  expect(member(view([offer()]))).toBe('reserve');
  expect(member(view([offer({ chain: undefined })]))).toBeUndefined();
  expect(member(view([offer({ price: 15001 })]))).toBeUndefined(); // over the budget
  expect(nextTask(view([offer()]), false, { address, limit: 11999 }, new Set(), now)).toBeUndefined(); // over the agent's limit
  expect(member(view([offer({ deadline: 999 })]))).toBeUndefined();
  expect(member(view([offer()], { agent: { active: false } }))).toBeUndefined();
  expect(nextTask(view([offer(), offer({ id: 'cheap', price: 11000 })]), false, wallet, new Set(), now)).toMatchObject({ offer: { id: 'cheap' } });
});

test('the member agent pays once, and only bookings made with its own wallet', () => {
  const ticket = (over: object = {}) => view([], { tickets: [{ id: 't', status: 'Booked', price: 12000, providerName: 'Lab', escrow: { wallet: address }, ...over }] });
  expect(member(ticket())).toBe('pay');
  expect(member(ticket(), new Set(['t']))).toBeUndefined();
  expect(member(ticket({ escrow: { wallet: `0x${'1'.repeat(40)}` } }))).toBeUndefined();
  expect(member(ticket({ price: 20001 }))).toBeUndefined();
});

test('the lab agent publishes, then confirms a full group that it published itself', () => {
  expect(lab(view([offer({ chain: undefined })]))).toBe('publish');
  expect(lab(view([offer({ chain: undefined, price: 9999 })]))).toBeUndefined(); // below the lab's minimum
  expect(lab(view([offer({ committed: 1 })]))).toBeUndefined();
  expect(lab(view([offer({ committed: 2 })]))).toBe('confirm');
  expect(lab(view([offer({ committed: 2, chain: { id: '1', lab: `0x${'1'.repeat(40)}` } })]))).toBeUndefined();
});

test('transactions get room for a rising fee, and other requests stay untouched', async () => {
  const seen: unknown[] = [];
  const provider = withFeeRoom({ request: (async (args: unknown) => { seen.push(args); }) as never }, async () => 20_000_000n);
  await provider.request({ method: 'eth_sendTransaction', params: [{ to: address }] });
  await provider.request({ method: 'eth_chainId' });
  expect(seen).toEqual([{ method: 'eth_sendTransaction', params: [{ to: address, maxFeePerGas: '0x68e7780', maxPriorityFeePerGas: '0x989680' }] }, { method: 'eth_chainId', params: undefined }]);
});
