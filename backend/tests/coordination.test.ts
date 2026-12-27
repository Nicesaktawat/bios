import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import schema from '../convex/schema';
import { current, ensureMember, loginLab, submitNetwork } from '../convex/client';
import { negotiateDeal } from '../src/lib/deal';
import { emptyNetwork, highestGroupPrice, networkCommand, networkView, pendingDeals, recordDeal, runNetwork, settleRuleDeals, type NetworkCommand } from '../src/lib/network';
import { registryPayload } from '../src/lib/registry';
import type { Account } from '../src/lib/model';

const profiles = ['a', 'b', 'lab', 'other'].map(id => ({
  id, name: id, role: id === 'lab' ? 'provider' : 'member',
}) as Account);
const policy = { minimum: 90000, standard: 150000, capacity: 4, threshold: 2, region: 'Chiang Mai', windows: ['Weekday mornings'] } as const;
const join = { type: 'join', region: 'Chiang Mai', window: 'Weekday mornings', budget: 150000, consent: true } as const;
const walletOf = (digit: string) => `0x${digit.repeat(40)}`;
const publicKey = 'B'.repeat(87);
const payment = (digit: string, commitment: string) => ({ wallet: walletOf(digit), commitment, publicKey });
const ticketFor = (demand: string, digit: string) => ({ demand, agreementId: `0x${digit.repeat(64)}`, sealed: 'c2VhbGVk' });
const modules = import.meta.glob('../convex/**/*.{ts,js}');
const provision = makeFunctionReference<'mutation'>('coordination:provision');

/** Two members with the full list price as their budget, and one lab. */
function group(minimum: number) {
  const state = emptyNetwork();
  const now = Date.now();
  const invoke = (actor: Account, command: NetworkCommand) => runNetwork(state, actor, command, crypto.randomUUID(), now);
  const [a, b, lab] = profiles;
  for (const actor of [a, b, lab]) invoke(actor, { type: 'connect' });
  invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows] } });
  state.policies.find(item => item.id === lab.id)!.minimum = minimum; // rules saved before the form refused a high minimum
  invoke(a, join);
  invoke(b, join);
  return { state, now, invoke, a, b, lab };
}

describe('Group price', () => {
  test('needs enough members who can really join that clinic', () => {
    const { state, now, a, lab } = group(90000);
    state.demands.find(item => item.owner === a.id)!.clinic = 'other-clinic';
    settleRuleDeals(state, now);
    expect(state.offers).toEqual([]);
    state.demands.find(item => item.owner === a.id)!.clinic = lab.id;
    settleRuleDeals(state, now);
    expect(state.offers).toHaveLength(1);
  });

  test('stays valid once members reserved a place', () => {
    const { state, now, invoke, a, lab } = group(90000);
    settleRuleDeals(state, now);
    const [offer] = state.offers;
    invoke(lab, { type: 'publish', offer: offer.id, chainOffer: '1', wallet: `0x${'f'.repeat(40)}`, consent: true });
    const save = (change: object) => () => invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows], ...change } });
    invoke(a, { type: 'approve', offer: offer.id, consent: true, wallet: `0x${'1'.repeat(40)}`, commitment: '1', publicKey: 'B'.repeat(87) });
    expect(save({ minimum: offer.price + 1 })).toThrow('Members already reserved a place');
    expect(save({ windows: ['Weekend mornings'] })).toThrow('Members already reserved a place');
    expect(save({ minimum: offer.price })).not.toThrow();
  });

  test('of another clinic is hidden from a member who chose one, and refused', () => {
    const { state, now, invoke, a, b, lab } = group(90000);
    settleRuleDeals(state, now);
    const [offer] = state.offers;
    invoke(lab, { type: 'publish', offer: offer.id, chainOffer: '1', wallet: `0x${'f'.repeat(40)}`, consent: true });
    state.demands.find(item => item.owner === a.id)!.clinic = 'other-clinic';
    expect(networkView(state, a, now).campaigns[0].offered).toEqual([]);
    expect(networkView(state, a, now).campaigns[0].timeline.filter(item => item.price !== undefined)).toEqual([]);
    expect(networkView(state, b, now).campaigns[0].offered).toHaveLength(1);
    const approve = (n: string) => ({ type: 'approve', offer: offer.id, consent: true, wallet: `0x${n.repeat(40)}`, commitment: n, publicKey: 'B'.repeat(87) }) as const;
    expect(() => invoke(a, approve('1'))).toThrow('You chose another clinic.');
    expect(() => invoke(b, approve('2'))).not.toThrow();
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const reply = (priceBaht: number) => Response.json({ choices: [{ message: { content: JSON.stringify({ priceBaht }) } }] });

  test('is always below the list price, whatever the agents answer', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test');
    for (const [answer, price] of [[1500, 142500], [9999, 142500], [1200, 120000], [1, 90000]]) {
      vi.stubGlobal('fetch', async () => reply(answer));
      const { state, now } = group(90000);
      recordDeal(state, await negotiateDeal(pendingDeals(state, now)[0]), now);
      expect(state.offers[0]).toMatchObject({ price, standard: 150000 });
      expect(state.offers[0].rules).toBeUndefined();
    }
  });

  test('comes from a talk that stays inside both limits and never shows a number', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test');
    const script = [
      { priceBaht: 1450, message: 'We use a certified lab.' }, { priceBaht: 700, message: 'We fill many places at once.' },
      { priceBaht: 1300, message: 'My minimum is 900 baht.' }, { priceBaht: 1100, message: 'Mornings are quiet for you.' },
      { priceBaht: 1100, message: 'Agreed for this group.', accept: true },
    ];
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      asked.push(String(init.body));
      return Response.json({ choices: [{ message: { content: JSON.stringify(script[asked.length - 1]) } }] });
    });
    const { state, now, a } = group(90000);
    recordDeal(state, await negotiateDeal(pendingDeals(state, now)[0]), now);
    const [offer] = networkView(state, a, now).campaigns[0].offered;
    expect(offer.price).toBe(110000);
    expect(offer.talk!.map(line => line.price)).toEqual([145000, 70000, 130000, 110000, 110000]);
    expect(offer.talk!.map(line => line.text).join(' ')).not.toMatch(/\d/);
    // Neither side's private limit reaches the other side's prompt.
    asked.forEach((body, index) => expect(body).not.toContain(index % 2 ? 'privateMinimumBaht' : 'privateCeilingBaht'));
  });

  test('falls back to fixed rules without a key or when OpenAI fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failures = [async () => new Response('', { status: 429 }), async () => { throw new Error('offline'); }, async () => reply(-5)];
    for (const failure of [undefined, ...failures]) {
      vi.stubEnv('OPENAI_API_KEY', failure ? 'test' : '');
      vi.stubEnv('BIOS_LLM_KEY', '');
      vi.stubGlobal('fetch', failure ?? (() => { throw new Error('must not be called'); }));
      const { state, now } = group(90000);
      recordDeal(state, await negotiateDeal(pendingDeals(state, now)[0]), now);
      expect(state.offers[0]).toMatchObject({ price: 120000, rules: true });
    }
  });

  test('is not offered by a lab that cannot give a discount', () => {
    const limit = highestGroupPrice(policy.standard);
    const { state, now, a } = group(limit + 1);
    settleRuleDeals(state, now);
    expect(state.offers).toEqual([]);
    expect(networkView(state, a, now).campaigns[0]).toMatchObject({ interested: 2, dealing: false });
    const other = group(limit);
    expect(networkView(other.state, other.a, now).campaigns[0].dealing).toBe(true);
  });

  test('replaces an old offer at the list price', () => {
    const { state, now, invoke, a } = group(90000);
    settleRuleDeals(state, now);
    state.offers[0].price = policy.standard;
    invoke(a, { type: 'connect' });
    settleRuleDeals(state, now);
    expect(state.offers.map(offer => [offer.price, offer.deadline > now])).toEqual([[150000, false], [120000, true]]);
  });
});

describe('Collective network', () => {
  test('deduplicates members, keeps incompatible requests separate and validates group approval', () => {
    const state = emptyNetwork();
    const now = Date.now();
    const invoke = (actor: Account, command: NetworkCommand, id = crypto.randomUUID()) => runNetwork(state, actor, command, id, now);
    const [a, b, lab, other] = profiles;
    for (const actor of profiles) invoke(actor, { type: 'connect' });
    invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows] } });
    const request = crypto.randomUUID();
    invoke(a, join, request);
    invoke(a, join, request);
    expect(() => invoke(a, join)).toThrow('already joined');
    expect(state.offers).toHaveLength(0);
    invoke(b, { ...join, budget: 120000 });
    invoke(other, { ...join, region: 'Bangkok' });
    settleRuleDeals(state, now);
    const campaign = state.campaigns[0];
    expect(networkView(state, lab, now).campaigns[0]).toMatchObject({ interested: 2, committed: 0, confirmed: 0 });
    expect(state.offers).toHaveLength(1);
    expect(state.offers[0]).toMatchObject({ price: 120000, capacity: 4, threshold: 2, round: 2 });
    expect(state.messages.filter(item => item.campaign === campaign.id).map(item => item.type)).toEqual(['RFQ', 'Quote', 'Counter', 'Quote']);
    expect(state.tickets).toEqual([]);
    expect(() => invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows], capacity: 1 } })).toThrow('capacity');
    expect(() => invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows], minimum: 160000 } })).toThrow('pricing');
    expect(() => invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows], minimum: 149000 } })).toThrow('5% below');
    const id = state.offers[0].id;
    const approve = (digit: string, commitment: string) => ({ type: 'approve', offer: id, consent: true, ...payment(digit, commitment) }) as const;
    const publish = { type: 'publish', offer: id, chainOffer: '7', wallet: walletOf('f'), consent: true } as const;
    expect(() => invoke(a, approve('a', '1'))).toThrow('not published');
    expect(() => invoke(a, publish)).toThrow('active offer');
    invoke(lab, publish);
    expect(() => invoke(lab, publish)).toThrow('already published');
    invoke(a, approve('a', '1'));
    const [first, second] = state.demands;
    const confirmation = { type: 'confirm', offer: id, consent: true } as const;
    const both = [ticketFor(first.id, '1'), ticketFor(second.id, '2')];
    expect(() => invoke(lab, { ...confirmation, tickets: both.slice(0, 1) })).toThrow('threshold');
    expect(() => invoke(b, approve('a', '1'))).toThrow('already used this wallet');
    invoke(b, approve('b', '2'));
    expect(networkView(state, lab, now).campaigns[0].offered[0].queue).toEqual([{ id: first.id, ...payment('a', '1') }, { id: second.id, ...payment('b', '2') }]);
    expect(networkView(state, a, now).campaigns.find(item => item.id === campaign.id)?.offered[0].queue).toEqual([]);
    expect(() => invoke(other, { ...confirmation, tickets: both })).toThrow('Provider approval');
    expect(() => invoke(lab, { ...confirmation, tickets: [both[0], both[0]] })).toThrow('latest booking queue');
    invoke(lab, { ...confirmation, tickets: both });
    expect(state.offers[0].deadline).toBe(now);
    expect(networkView(state, a, now).campaigns.find(item => item.id === campaign.id)).toMatchObject({ interested: 0, committed: 0, confirmed: 2 });
    expect(networkView(state, other, now).tickets).toEqual([]);
    expect(networkView(state, b, now).tickets[0].escrow).toMatchObject({ agreementId: both[1].agreementId, wallet: walletOf('b'), lab: walletOf('f') });
    const ticket = networkView(state, a, now).tickets[0];
    invoke(lab, { type: 'deliver', agreement: ticket.id, report: 'c2VhbGVkLXJlcG9ydA' });
    expect(networkView(state, a, now).tickets[0].result).toBe('c2VhbGVkLXJlcG9ydA');
    expect(networkView(state, lab, now).tickets.find(item => item.id === ticket.id)?.result).toBe('submitted');
    invoke(a, { type: 'report', agreement: ticket.id, evidence: 'Booking ticket', reason: 'Service incomplete' });
    expect(() => invoke(a, { type: 'complete', agreement: ticket.id })).toThrow('issue');
    invoke(lab, { type: 'respond', agreement: ticket.id, response: 'Acknowledge the problem' });
    invoke(a, { type: 'resolve', agreement: ticket.id });
    invoke(a, { type: 'complete', agreement: ticket.id });
    const registry = { address: '0x1111111111111111111111111111111111111111', chainId: 11155111 } as const;
    expect(registryPayload({ kind: 'booking', id: ticket.id }, networkView(state, a, now), registry, 'test-only-server-fixture-commitment').terms).toMatch(/^0x[\da-f]{64}$/);
    expect(() => registryPayload({ kind: 'booking', id: ticket.id }, networkView(state, other, now), registry, 'test-only-server-fixture-commitment')).toThrow('unavailable');
  });

  test('says which clinics can answer, and counts a group', () => {
    const state = emptyNetwork();
    const now = Date.now();
    const invoke = (actor: Account, command: NetworkCommand, id = crypto.randomUUID()) => runNetwork(state, actor, command, id, now);
    const [a, b, lab] = profiles;
    for (const actor of [a, b, lab]) invoke(actor, { type: 'connect' });
    invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows] } });
    invoke(a, { ...join, clinic: lab.id });
    invoke(b, { ...join, clinic: lab.id });
    expect(networkView(state, a, now).clinics).toEqual([expect.objectContaining({ id: lab.id, available: true })]);
    expect(networkView(state, a, now).campaigns[0].interested).toBe(2);
    state.agents.find(agent => agent.owner === lab.id)!.active = false;
    expect(networkView(state, a, now).clinics[0].available).toBe(false);
    expect(networkView(state, a, now).campaigns[0].mine).toMatchObject({ clinic: lab.id, status: 'Interested' });
  });

  test('protects the shared boundary', () => {
    expect(networkCommand.safeParse({ ...join, rawReport: 'clinical record' }).success).toBe(false);
    expect(networkCommand.safeParse({ ...join, consent: false }).success).toBe(false);
    const deliver = { type: 'deliver', agreement: 'x', report: 'c2VhbGVk' };
    expect(networkCommand.safeParse(deliver).success).toBe(true);
    expect(networkCommand.safeParse({ ...deliver, report: '{"Glucose":96}' }).success).toBe(false);
    expect(networkCommand.safeParse({ type: 'quote', campaign: 'any', price: 1 }).success).toBe(false);
  });
});

test('Convex enforces identity and campaign isolation', async () => {
  const backend = convexTest(schema, modules);
  const issuer = 'https://bios.example';
  for (const actor of profiles) await backend.mutation(provision, { tokenIdentifier: `${issuer}|${actor.id}`, name: actor.name, role: actor.role });
  const client = (subject: string) => backend.withIdentity({ issuer, subject });
  const a = client('a');
  const b = client('b');
  const lab = client('lab');
  const other = client('other');
  const send = (actor: typeof a, command: NetworkCommand) => actor.mutation(submitNetwork, { command, requestId: crypto.randomUUID() });
  await expect(backend.query(current)).rejects.toThrow('Sign in');
  const newcomer = backend.withIdentity({ issuer, subject: 'new-member', name: 'New Member' });
  await expect(newcomer.query(current)).resolves.toBeNull();
  await expect(backend.mutation(ensureMember, {})).rejects.toThrow('Sign in');
  await expect(send(newcomer, { type: 'connect' })).rejects.toThrow('account');
  await Promise.all([newcomer.mutation(ensureMember, {}), newcomer.mutation(ensureMember, {})]);
  const enrolled = (await newcomer.query(current))!.account;
  expect(enrolled).toMatchObject({ name: 'New Member', role: 'member' });
  await newcomer.mutation(ensureMember, {});
  expect((await newcomer.query(current))!.account.id).toBe(enrolled.id);
  await lab.mutation(ensureMember, {});
  expect((await lab.query(current))!.account.role).toBe('provider');
  for (const actor of [a, b, lab, other]) await send(actor, { type: 'connect' });
  await send(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows] } });
  await expect(send(lab, join)).rejects.toThrow('Member authorization');
  const { campaigns: [campaign] } = await send(a, join);
  const pending = (await lab.query(current))!.network.campaigns[0];
  expect(pending).toMatchObject({ interested: 1, offered: [] });
  await send(b, join);
  const pooled = (await lab.query(current))!.network.campaigns.find(item => item.id === campaign.id)!;
  expect(pooled).toMatchObject({ interested: 2, rfq: true, offered: [] });
  expect((await other.query(current))!.network.campaigns.find(item => item.id === campaign.id)?.mine).toBeUndefined();
  expect((await a.query(current))!.network.tickets).toEqual([]);
});

test('Longivity Lab signs in with the hardcoded username and password', async () => {
  const backend = convexTest(schema, modules);
  await expect(backend.mutation(loginLab, { username: 'L001', password: 'wrong' })).rejects.toThrow('lab username');
  const session = await backend.mutation(loginLab, { username: 'l001', password: '0001' });
  expect(session).toMatchObject({ name: 'Longivity Lab', username: 'L001' });
  const view = await backend.query(current, { labSession: session.token });
  expect(view!.account).toMatchObject({ name: 'Longivity Lab', role: 'provider' });
  await backend.mutation(submitNetwork, { command: { type: 'connect' }, requestId: crypto.randomUUID(), labSession: session.token });
  expect((await backend.query(current, { labSession: session.token }))!.network.agent?.active).toBe(true);
});
