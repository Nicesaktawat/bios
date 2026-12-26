import type { QueryCtx, MutationCtx } from './_generated/server';
import { ConvexError } from 'convex/values';
import type { NetworkState } from '../src/lib/network';

const tables = {
  agents: 'agents', policies: 'networkPolicies', campaigns: 'campaigns', demands: 'demands',
  offers: 'offers', tickets: 'networkTickets', messages: 'messages', requests: 'networkRequests',
} as const;

export async function readNetwork(ctx: QueryCtx): Promise<NetworkState> {
  const pairs = await Promise.all(Object.entries(tables).map(async ([name, table]) => {
    const rows = await ctx.db.query(table).take(401);
    if (rows.length > 400) throw new ConvexError('Prototype workspace limit reached.');
    return [name, rows.map(row => row.body)] as const;
  }));
  const state = Object.fromEntries(pairs) as NetworkState;
  await Promise.all(state.policies.filter(policy => !policy.name).map(async policy => {
    const id = ctx.db.normalizeId('users', policy.id);
    if (!id) return;
    const account = await ctx.db.get('users', id);
    if (account?.role === 'provider') policy.name = account.name;
  }));
  return state;
}

export async function writeNetwork(ctx: MutationCtx, state: NetworkState, before: NetworkState) {
  for (const key of Object.keys(tables) as (keyof NetworkState)[]) {
    const table = tables[key];
    const prior = new Map(before[key].map(row => [row.id, JSON.stringify(row)]));
    for (const row of state[key]) {
      if (prior.get(row.id) === JSON.stringify(row)) continue;
      const existing = await ctx.db.query(table).withIndex('by_key', q => q.eq('key', row.id)).unique();
      const doc = {
        key: row.id, body: row,
        ...(table === 'agents' || table === 'demands' ? { owner: (row as { owner: string }).owner } : {}),
        ...(table === 'offers' ? { provider: (row as { provider: string }).provider } : {}),
        ...(table === 'messages' ? { campaign: (row as { campaign: string }).campaign } : {}),
        ...(table === 'networkTickets' ? { memberId: (row as { member: string }).member, providerId: (row as { provider: string }).provider } : {}),
      };
      if (existing) await ctx.db.replace(table, existing._id, doc as never);
      else await ctx.db.insert(table, doc as never);
    }
  }
}
