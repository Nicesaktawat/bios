import { internalMutation, internalQuery, mutation, query, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { ConvexError, v } from 'convex/values';
import type { Account } from '../src/lib/model';
import { networkCommand, networkView, pendingDeals as listDeals, recordDeal, requestIdSchema, runNetwork } from '../src/lib/network';
import { readNetwork, writeNetwork } from './networkStore';

async function requireIdentity(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError('Sign in to continue.');
  return identity;
}

function findAccount(ctx: QueryCtx, key: string) {
  return ctx.db.query('users').withIndex('by_key', q => q.eq('key', key)).unique();
}

async function findActor(ctx: QueryCtx): Promise<Account | null> {
  const identity = await requireIdentity(ctx);
  const user = await findAccount(ctx, identity.tokenIdentifier);
  return user ? { id: user._id, name: user.name, role: user.role } : null;
}

export const current = query({
  args: {},
  handler: async ctx => {
    const actor = await findActor(ctx);
    if (!actor) return null;
    return { account: actor, network: networkView(await readNetwork(ctx), actor, Date.now()) };
  },
});

export const ensureMember = mutation({
  args: {},
  handler: async ctx => {
    const identity = await requireIdentity(ctx);
    const key = identity.tokenIdentifier;
    if (await findAccount(ctx, key)) return null;
    const name = identity.name?.trim().slice(0, 80) || identity.givenName?.trim().slice(0, 80) || 'Member';
    await ctx.db.insert('users', { key, name, role: 'member', opening: 0, connected: false });
    return null;
  },
});

export const submitNetwork = mutation({
  args: { command: v.any(), requestId: v.string() },
  handler: async (ctx, args) => {
    const actor = await findActor(ctx);
    if (!actor) throw new ConvexError('Finish setting up your BIOS account.');
    const command = networkCommand.safeParse(args.command);
    if (!command.success || !requestIdSchema.safeParse(args.requestId).success) throw new ConvexError('Invalid network command.');
    const state = await readNetwork(ctx);
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    const now = Date.now();
    try { runNetwork(state, actor, command.data, args.requestId, now); }
    catch (err) { throw new ConvexError(err instanceof Error ? err.message : 'Command rejected.'); }
    await writeNetwork(ctx, state, before);
    if (listDeals(state, now).length) await ctx.scheduler.runAfter(0, internal.deal.run, {});
    return networkView(state, actor, now);
  },
});

export const listPendingDeals = internalQuery({
  args: {},
  handler: async ctx => listDeals(await readNetwork(ctx), Date.now()),
});

export const commitDeal = internalMutation({
  args: { campaign: v.string(), provider: v.string(), initial: v.number(), counter: v.number(), final: v.number(), rules: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const state = await readNetwork(ctx);
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    recordDeal(state, args, Date.now());
    await writeNetwork(ctx, state, before);
    return null;
  },
});

export const matchExistingDemand = internalMutation({
  args: {},
  handler: async ctx => {
    const state = await readNetwork(ctx);
    if (listDeals(state, Date.now()).length) await ctx.scheduler.runAfter(0, internal.deal.run, {});
    return null;
  },
});

export const recordRegistry = internalMutation({
  args: {
    owner: v.string(), target: v.object({ kind: v.union(v.literal('agent'), v.literal('booking')), id: v.string() }),
    receipt: v.object({ hash: v.string(), chainId: v.number(), registry: v.string(), block: v.string() }),
  },
  handler: async (ctx, args) => {
    const state = await readNetwork(ctx);
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    const target = args.target.kind === 'agent'
      ? state.agents.find(item => item.id === args.target.id && item.owner === args.owner && item.active)
      : state.tickets.find(item => item.id === args.target.id && [item.member, item.provider].includes(args.owner));
    if (!target || (target.registry && target.registry.hash !== args.receipt.hash)) throw new ConvexError('Registry record unavailable.');
    target.registry = args.receipt;
    await writeNetwork(ctx, state, before);
  },
});

export const provision = internalMutation({
  args: {
    tokenIdentifier: v.string(), name: v.string(), role: v.union(v.literal('member'), v.literal('provider')),
  },
  handler: async (ctx, args) => {
    const { tokenIdentifier: key, name, role } = args;
    const existing = await findAccount(ctx, key);
    if (existing) throw new ConvexError('Account already provisioned.');
    const accountId = await ctx.db.insert('users', { key, name, role, opening: 0, connected: false });
    if (role === 'provider') await ctx.db.insert('providers', { key: accountId, providerId: accountId, body: { name } });
  },
});
