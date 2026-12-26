import { expect, test } from 'vitest';
import type { NetworkView } from '@bios/backend/network';
import { nextTask, retryDelay, waitingFor } from '../src/lib/agent-wallet';
import { service } from '@bios/backend/network';
import { asApproved, bookingProgress, deadlines, disputeWarning } from '../src/lib/escrow';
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

test('a chat approval raises the cap for its own place and time only', () => {
  const at = (window: string) => view([offer()], { campaigns: [{ region: 'Chiang Mai', window, closesAt: 2000, offered: [offer()], mine: { status: 'Interested', budget: 15000 } }] });
  const capped = { address, limit: 5000, approved: { 'Chiang Mai/Weekend mornings': { limit: 15000, until: 1500 } } };
  expect(nextTask(at('Weekend mornings'), false, capped, new Set(), now)?.kind).toBe('reserve');
  expect(nextTask(at('Weekday mornings'), false, capped, new Set(), now)).toBeUndefined();
  expect(waitingFor(at('Weekday mornings'), false, { ...capped, on: true }, 1_000_000n, now)).toContain('may pay at most 0.05 USDC');
  expect(nextTask(at('Weekend mornings'), false, capped, new Set(), 1501)).toBeUndefined(); // the approval ended
});

test('the member agent pays once, and only bookings made with its own wallet', () => {
  const ticket = (over: object = {}) => view([], { tickets: [{ id: 't', status: 'Booked', price: 12000, providerName: 'Lab', escrow: { wallet: address }, ...over }] });
  expect(member(ticket())).toBe('pay');
  expect(member(ticket(), new Set(['t']))).toBeUndefined();
  expect(member(ticket({ escrow: { wallet: `0x${'1'.repeat(40)}` } }))).toBeUndefined();
  // Reserved earlier under a higher limit: a later, lower limit must not strand it.
  expect(nextTask(ticket(), false, { address, limit: 5000 }, new Set(), now)?.kind).toBe('pay');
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

test('a waiting agent says why, and what to do', () => {
  const why = (data: NetworkView, over: object = {}, spendable = 1_000_000n, provider = false) => waitingFor(data, provider, { ...wallet, on: true, ...over }, spendable, now);
  expect(why(view([offer()]), { limit: 5000 })).toBe('Stopped: the price is 0.12 USDC, but your agent may pay at most 0.05 USDC. Press Pause, then Set up agent to raise it.');
  expect(why(view([offer({ price: 16000 })]))).toContain('above your budget of 0.15 USDC');
  expect(why(view([offer()]), {}, 119_999n)).toContain('does not have enough left');
  expect(why(view([offer({ chain: undefined })]))).toBe('On. Waiting for Lab to publish the price.');
  expect(why(view([offer()]), { on: false })).toContain('Press Resume');
  expect(why(view([offer()], { agent: { active: false } }))).toContain('Connect to the network');
  expect(why(view([offer()]))).toContain('Watching for the next step');
  expect(why(view([offer({ committed: 1 })]), {}, 0n, true)).toContain('1 of 2 members have reserved');
  const mine = (address: string) => view([offer()], { campaigns: [{ closesAt: 2000, offered: [offer()], mine: { status: 'Committed', budget: 15000, payment: { wallet: address } } }] });
  expect(why(mine(`0x${'1'.repeat(40)}`))).toContain('your agent will not pay');
  expect(why(mine(address))).toContain('Your place is reserved');
});

test('a dispute about a complete report comes with a warning, not a ban', () => {
  expect(disputeWarning('incomplete', { ordered: 5, delivered: 5 })).toContain('all 5 of 5 tests');
  expect(disputeWarning('incomplete', { ordered: 5, delivered: 4 })).toBeUndefined();
  expect(disputeWarning('late', { ordered: 5, delivered: 5 })).toBeUndefined();
  expect(disputeWarning('incomplete')).toBeUndefined();
});

test('repeated failures wait longer, up to four minutes', () => {
  expect([1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 240_000]);
});

test('the chat says where the money is after a refund or a dispute', () => {
  const text = (status: Parameters<typeof bookingProgress>[0]) => bookingProgress(status, '0.13 USDC', 'Lab', 'Mon');
  expect(text('Funded')).toBe('0.13 USDC is in escrow. Show your pass at Lab, Mon.');
  expect(text('Refunded')).not.toContain('escrow');
  expect(text('Disputed')).toContain('until the jurors decide');
  expect(text('Settled')).toContain('received the payment');
});

test('a booking is paid only for the approved tests and dates', () => {
  const appointmentAt = 1_800_000_000_000;
  const { bookBy, cancelBy, deliverBy } = deadlines({ deadline: appointmentAt, appointmentAt });
  const signed = (terms: object = {}, details: object = {}) => ({
    terms: { quoteExpiry: BigInt(bookBy), cancelBy: BigInt(cancelBy), deliverBy: BigInt(deliverBy), reviewWindow: 3 * 86400, ...terms },
    details: { labName: 'Lab', service: service.title, items: [...service.items], ...details } }) as unknown as Parameters<typeof asApproved>[0];
  expect(asApproved(signed(), appointmentAt)).toBe(true);
  expect(asApproved(signed({}, { items: service.items.slice(1) }), appointmentAt)).toBe(false);
  expect(asApproved(signed({ reviewWindow: 3600 }), appointmentAt)).toBe(false);
  expect(asApproved(signed({ deliverBy: BigInt(deliverBy) + 86400n }), appointmentAt)).toBe(false);
});
