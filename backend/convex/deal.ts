import { internalAction } from './_generated/server';
import { makeFunctionReference } from 'convex/server';
import { negotiateDeal } from '../src/lib/deal';
import type { DealBrief, DealResult } from '../src/lib/network';

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
type Progress = { done: true } | { done: false; initial?: number; counter?: number; final?: number };

export const run = internalAction({
  args: {},
  handler: async ctx => {
    const briefs = await ctx.runQuery(makeFunctionReference<'query', Record<string, never>, DealBrief[]>('coordination:listPendingDeals'), {});
    for (const brief of briefs) {
      const progress = () => ctx.runQuery(makeFunctionReference<'query', { campaign: string; provider: string }, Progress>('coordination:readDealProgress'), {
        campaign: brief.campaign, provider: brief.provider,
      });
      let current = await progress();
      if (current.done) continue;
      const result = await negotiateDeal(brief);
      if (current.initial === undefined) {
        await ctx.runMutation(makeFunctionReference<'mutation', { campaign: string; provider: string; initial: number }, null>('coordination:commitDealOpening'), {
          campaign: brief.campaign, provider: brief.provider, initial: result.initial,
        });
        await pause(900);
        current = await progress();
      }
      if (current.done) continue;
      if (current.counter === undefined) {
        await ctx.runMutation(makeFunctionReference<'mutation', { campaign: string; provider: string; counter: number }, null>('coordination:commitDealCounter'), {
          campaign: brief.campaign, provider: brief.provider, counter: result.counter,
        });
        await pause(900);
        current = await progress();
      }
      if (current.done || current.initial === undefined || current.counter === undefined) continue;
      if (current.final === undefined) {
        await ctx.runMutation(makeFunctionReference<'mutation', { campaign: string; provider: string; final: number }, null>('coordination:commitDealFinal'), {
          campaign: brief.campaign, provider: brief.provider, final: result.final,
        });
        await pause(900);
        current = await progress();
      }
      if (current.done || current.initial === undefined || current.counter === undefined || current.final === undefined) continue;
      await ctx.runMutation(makeFunctionReference<'mutation', DealResult, null>('coordination:commitDeal'), result);
    }
    return null;
  },
});
