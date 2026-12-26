import { createPublicKey, verify } from 'node:crypto';
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import { describe, expect, test } from 'vitest';
import schema from '../convex/schema';
import { current, ensureMember, submitNetwork } from '../convex/client';
import { emptyNetwork, networkCommand, networkView, runNetwork, settleRuleDeals, type NetworkCommand } from '../src/lib/network';
import { signTicket } from '../src/lib/ticket';
import { registryPayload } from '../src/lib/registry';
import type { Account } from '../src/lib/model';

const profiles = ['a', 'b', 'lab', 'other'].map(id => ({
  id, name: id, role: id === 'lab' ? 'provider' : 'member',
}) as Account);
const policy = { minimum: 90000, standard: 150000, capacity: 4, threshold: 2, region: 'Chiang Mai', windows: ['Weekday mornings'] } as const;
const join = { type: 'join', region: 'Chiang Mai', window: 'Weekday mornings', budget: 150000, consent: true } as const;
const modules = import.meta.glob('../convex/**/*.{ts,js}');
const provision = makeFunctionReference<'mutation'>('coordination:provision');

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
    const id = state.offers[0].id;
    invoke(a, { type: 'approve', offer: id, consent: true, shareResult: true });
    const confirmation = { type: 'confirm', offer: id, consent: true, demandIds: [state.demands[0].id] } as const;
    expect(() => invoke(lab, { ...confirmation, demandIds: [...confirmation.demandIds] })).toThrow('threshold');
    invoke(b, { type: 'approve', offer: id, consent: true, shareResult: false });
    expect(() => invoke(other, { ...confirmation, demandIds: state.demands.slice(0, 2).map(item => item.id) })).toThrow('Provider approval');
    invoke(lab, { ...confirmation, demandIds: state.demands.slice(0, 2).map(item => item.id) });
    expect(networkView(state, a, now).campaigns.find(item => item.id === campaign.id)).toMatchObject({ interested: 0, committed: 0, confirmed: 2 });
    expect(networkView(state, other, now).tickets).toEqual([]);
    expect(networkView(state, b, now).tickets[0].shareResult).toBe(false);
    const ticket = networkView(state, a, now).tickets[0];
    invoke(lab, { type: 'deliver', agreement: ticket.id });
    expect(networkView(state, a, now).tickets[0].result).toMatch(/^demo-result/);
    expect(networkView(state, lab, now).tickets.find(item => item.id === ticket.id)?.result).toBe('submitted');
    invoke(a, { type: 'report', agreement: ticket.id, evidence: 'Booking ticket', reason: 'Price mismatch' });
    expect(() => invoke(a, { type: 'complete', agreement: ticket.id })).toThrow('issue');
    invoke(lab, { type: 'respond', agreement: ticket.id, response: 'Acknowledge price mismatch' });
    invoke(a, { type: 'resolve', agreement: ticket.id });
    invoke(a, { type: 'complete', agreement: ticket.id });
    const signed = JSON.parse(signTicket(ticket, true));
    expect(verify(null, Buffer.from(signed.payload, 'base64url'), createPublicKey(signed.issuerPublicKey), Buffer.from(signed.signature, 'base64url'))).toBe(true);
    const registry = { address: '0x1111111111111111111111111111111111111111', chainId: 11155111 } as const;
    expect(registryPayload({ kind: 'booking', id: ticket.id }, networkView(state, a, now), registry, 'test-only-server-fixture-commitment').terms).toMatch(/^0x[\da-f]{64}$/);
    expect(() => registryPayload({ kind: 'booking', id: ticket.id }, networkView(state, other, now), registry, 'test-only-server-fixture-commitment')).toThrow('unavailable');
  });

  test('counts members who selected the same clinic', () => {
    const state = emptyNetwork();
    const now = Date.now();
    const invoke = (actor: Account, command: NetworkCommand, id = crypto.randomUUID()) => runNetwork(state, actor, command, id, now);
    const [a, b, lab] = profiles;
    for (const actor of [a, b, lab]) invoke(actor, { type: 'connect' });
    invoke(lab, { type: 'policy', policy: { ...policy, windows: [...policy.windows] } });
    invoke(a, { ...join, clinic: lab.id });
    invoke(b, { ...join, clinic: lab.id });
    expect(networkView(state, a, now).clinics).toEqual([expect.objectContaining({ id: lab.id, interested: 2 })]);
    expect(networkView(state, a, now).campaigns[0].mine).toMatchObject({ clinic: lab.id, status: 'Interested' });
  });

  test('protects the shared boundary', () => {
    expect(networkCommand.safeParse({ ...join, rawReport: 'clinical record' }).success).toBe(false);
    expect(networkCommand.safeParse({ ...join, consent: false }).success).toBe(false);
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
