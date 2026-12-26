import { internalAction } from './_generated/server';
import { makeFunctionReference } from 'convex/server';
import { negotiateDeal } from '../src/lib/deal';
import type { DealBrief } from '../src/lib/network';

export const run = internalAction({
  args: {},
  handler: async ctx => {
    const briefs = await ctx.runQuery(makeFunctionReference<'query', Record<string, never>, DealBrief[]>('coordination:listPendingDeals'), {});
    for (const brief of briefs) {
      const result = await negotiateDeal(brief);
      await ctx.runMutation(makeFunctionReference<'mutation'>('coordination:commitDeal'), result);
    }
    return null;
  },
});
