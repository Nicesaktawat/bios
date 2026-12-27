import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { ConvexError, v } from 'convex/values';
import type { Account } from '../src/lib/model';
import { findLongivityLab, labAccountKey, longivityLabs } from '../src/lib/labs';
import { canRunDemoDeal, normalizedEmail } from '../src/lib/demo-accounts';
import { dealProgress, networkCommand, networkView, pendingDeals as listDeals, recordDeal, recordDealCounter, recordDealFinal, recordDealOpening, regions, requestIdSchema, runNetwork, windows } from '../src/lib/network';
import { readNetwork, writeNetwork } from './networkStore';

const labSessionTtl = 7 * 24 * 60 * 60 * 1000;

async function requireIdentity(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError('Sign in to continue.');
  return identity;
}

function findAccount(ctx: QueryCtx, key: string) {
  return ctx.db.query('users').withIndex('by_key', q => q.eq('key', key)).unique();
}

async function findLabActor(ctx: QueryCtx, labSession: string): Promise<Account> {
  const session = await ctx.db.query('labSessions').withIndex('by_token', q => q.eq('token', labSession)).unique();
  if (!session || session.expires < Date.now()) throw new ConvexError('Sign in to continue.');
  const user = await findAccount(ctx, labAccountKey(session.username));
  if (!user || user.role !== 'provider') throw new ConvexError('Sign in to continue.');
  return { id: user._id, name: user.name, role: user.role };
}

async function findActor(ctx: QueryCtx, labSession?: string): Promise<Account | null> {
  if (labSession) return findLabActor(ctx, labSession);
  const identity = await requireIdentity(ctx);
  const user = await findAccount(ctx, identity.tokenIdentifier);
  return user ? { id: user._id, name: user.name, role: user.role } : null;
}

async function ensureLabAccount(ctx: MutationCtx, username: string, name: string) {
  const key = labAccountKey(username);
  const existing = await findAccount(ctx, key);
  if (existing) {
    if (existing.role !== 'provider' || existing.name !== name) await ctx.db.patch(existing._id, { name, role: 'provider' });
    return existing._id;
  }
  const accountId = await ctx.db.insert('users', { key, name, role: 'provider', opening: 0, connected: false });
  await ctx.db.insert('providers', { key: accountId, providerId: accountId, body: { name } });
  return accountId;
}

async function currentDemoRun(ctx: QueryCtx) {
  const row = await ctx.db.query('demoRuns').withIndex('by_key', q => q.eq('key', 'current')).unique();
  return row ? {
    id: row._id, startedBy: row.startedBy, startedAt: row.startedAt, status: row.status,
    ...(row.region ? { region: row.region } : {}), ...(row.window ? { window: row.window } : {}),
    ...(row.clinic ? { clinic: row.clinic } : {}),
  } : null;
}

async function rememberEmail(ctx: MutationCtx, userId: Id<'users'>, email?: string) {
  if (!email) return;
  const user = await ctx.db.get('users', userId);
  if (user && user.email !== email) await ctx.db.patch(userId, { email });
}

export const current = query({
  args: { labSession: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await findActor(ctx, args.labSession);
    if (!actor) return null;
    return { account: actor, network: networkView(await readNetwork(ctx), actor, Date.now()), demoRun: await viewerDemoRun(ctx, actor) };
  },
});

export const loginLab = mutation({
  args: { username: v.string(), password: v.string() },
  handler: async (ctx, args) => {
    const lab = findLongivityLab(args.username, args.password);
    if (!lab) throw new ConvexError('Check the lab username and password.');
    await ensureLabAccount(ctx, lab.username, lab.name);
    const token = crypto.randomUUID();
    await ctx.db.insert('labSessions', { token, username: lab.username, expires: Date.now() + labSessionTtl });
    return { token, name: lab.name, username: lab.username };
  },
});

export const logoutLab = mutation({
  args: { labSession: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db.query('labSessions').withIndex('by_token', q => q.eq('token', args.labSession)).unique();
    if (session) await ctx.db.delete(session._id);
    return null;
  },
});

export const seedLabs = internalMutation({
  args: {},
  handler: async ctx => {
    for (const lab of longivityLabs) await ensureLabAccount(ctx, lab.username, lab.name);
    return longivityLabs.map(lab => lab.username);
  },
});

export const ensureMember = mutation({
  args: {},
  handler: async ctx => {
    const identity = await requireIdentity(ctx);
    const key = identity.tokenIdentifier;
    const existing = await findAccount(ctx, key);
    const email = normalizedEmail(identity.email);
    if (existing) {
      await rememberEmail(ctx, existing._id, email);
      return null;
    }
    const name = identity.name?.trim().slice(0, 80) || identity.givenName?.trim().slice(0, 80) || 'Member';
    await ctx.db.insert('users', { key, name, role: 'member', opening: 0, connected: false, ...(email ? { email } : {}) });
    return null;
  },
});

async function memberDemoEmail(ctx: QueryCtx, userEmail?: string) {
  const identity = await ctx.auth.getUserIdentity();
  return normalizedEmail(identity?.email) ?? normalizedEmail(userEmail);
}

async function requireDemoMember(ctx: MutationCtx, emailArg?: string) {
  const identity = await requireIdentity(ctx);
  const user = await findAccount(ctx, identity.tokenIdentifier);
  if (!user || user.role !== 'member') throw new ConvexError('Member access required.');
  const tokenEmail = normalizedEmail(identity.email);
  if (tokenEmail && !canRunDemoDeal(tokenEmail)) throw new ConvexError('This account cannot start the demo deal.');
  const email = tokenEmail ?? normalizedEmail(emailArg) ?? user.email;
  await rememberEmail(ctx, user._id, email);
  if (!canRunDemoDeal(email)) throw new ConvexError('This account cannot start the demo deal.');
  return user;
}

async function viewerDemoRun(ctx: QueryCtx, actor: Account) {
  const run = await currentDemoRun(ctx);
  if (!run) return null;
  if (actor.role !== 'member') return null;
  const user = await ctx.db.get('users', actor.id as Id<'users'>);
  const email = await memberDemoEmail(ctx, user?.email);
  return canRunDemoDeal(email) ? run : null;
}

export const rememberDemoEmail = mutation({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const user = await findAccount(ctx, identity.tokenIdentifier);
    if (!user || user.role !== 'member') return null;
    const tokenEmail = normalizedEmail(identity.email);
    if (tokenEmail && !canRunDemoDeal(tokenEmail)) return null;
    const email = tokenEmail ?? normalizedEmail(args.email);
    if (canRunDemoDeal(email)) await rememberEmail(ctx, user._id, email);
    return null;
  },
});

export const startDemoRun = mutation({
  args: { email: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const user = await requireDemoMember(ctx, args.email);
    const current = await ctx.db.query('demoRuns').withIndex('by_key', q => q.eq('key', 'current')).unique();
    const next = { key: 'current', startedBy: user._id, startedAt: Date.now(), status: 'running' as const };
    if (current) await ctx.db.replace(current._id, next);
    else await ctx.db.insert('demoRuns', next);
    return currentDemoRun(ctx);
  },
});

export const setDemoPlan = mutation({
  args: { region: v.string(), window: v.string(), clinic: v.string(), email: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireDemoMember(ctx, args.email);
    if (!regions.includes(args.region as typeof regions[number]) || !windows.includes(args.window as typeof windows[number])) {
      throw new ConvexError('Choose a valid demo campaign.');
    }
    const current = await ctx.db.query('demoRuns').withIndex('by_key', q => q.eq('key', 'current')).unique();
    if (!current || current.status !== 'running') throw new ConvexError('No demo deal is running.');
    if (!current.window) await ctx.db.patch(current._id, { region: args.region, window: args.window, clinic: args.clinic });
    return null;
  },
});

export const finishDemoRun = mutation({
  args: { labSession: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await findActor(ctx, args.labSession);
    if (!actor) throw new ConvexError('Sign in to continue.');
    if (actor.role !== 'member') throw new ConvexError('This account cannot finish the demo deal.');
    const user = await ctx.db.get('users', actor.id as Id<'users'>);
    if (!canRunDemoDeal(await memberDemoEmail(ctx, user?.email))) throw new ConvexError('This account cannot finish the demo deal.');
    const current = await ctx.db.query('demoRuns').withIndex('by_key', q => q.eq('key', 'current')).unique();
    if (current?.status === 'running') await ctx.db.patch(current._id, { status: 'done' });
    return null;
  },
});

export const submitNetwork = mutation({
  args: { command: v.any(), requestId: v.string(), labSession: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await findActor(ctx, args.labSession);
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

export const readDealProgress = internalQuery({
  args: { campaign: v.string(), provider: v.string() },
  handler: async (ctx, args) => dealProgress(await readNetwork(ctx), args.campaign, args.provider, Date.now()),
});

export const commitDealOpening = internalMutation({
  args: { campaign: v.string(), provider: v.string(), initial: v.number() },
  handler: async (ctx, args) => {
    const state = await readNetwork(ctx);
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    recordDealOpening(state, args, Date.now());
    await writeNetwork(ctx, state, before);
    return null;
  },
});

export const commitDealCounter = internalMutation({
  args: { campaign: v.string(), provider: v.string(), counter: v.number() },
  handler: async (ctx, args) => {
    const state = await readNetwork(ctx);
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    recordDealCounter(state, args, Date.now());
    await writeNetwork(ctx, state, before);
    return null;
  },
});

export const commitDealFinal = internalMutation({
  args: { campaign: v.string(), provider: v.string(), final: v.number() },
  handler: async (ctx, args) => {
    const state = await readNetwork(ctx);
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    recordDealFinal(state, args, Date.now());
    await writeNetwork(ctx, state, before);
    return null;
  },
});

export const commitDeal = internalMutation({
  args: { campaign: v.string(), provider: v.string(), initial: v.number(), counter: v.number(), final: v.number(), rules: v.optional(v.boolean()),
    talk: v.optional(v.array(v.object({ role: v.union(v.literal('provider'), v.literal('collective')), price: v.number(), text: v.string() }))) },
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
