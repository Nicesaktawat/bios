import { internalAction } from './_generated/server';
import { makeFunctionReference } from 'convex/server';
import { priceDealStep } from '../src/lib/deal';
import type { DealBrief } from '../src/lib/network';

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
      let rules = false;
      if (current.done) continue;
      if (current.initial === undefined) {
        const opening = await priceDealStep(brief, 'opening');
        rules = opening.rules;
        await ctx.runMutation(makeFunctionReference<'mutation', { campaign: string; provider: string; initial: number }, null>('coordination:commitDealOpening'), {
          campaign: brief.campaign, provider: brief.provider, initial: opening.price,
        });
        await pause(900);
        current = await progress();
      }
      if (current.done) continue;
      if (current.counter === undefined) {
        const counter = await priceDealStep(brief, 'counter', current.initial);
        rules = rules || counter.rules;
        await ctx.runMutation(makeFunctionReference<'mutation', { campaign: string; provider: string; counter: number }, null>('coordination:commitDealCounter'), {
          campaign: brief.campaign, provider: brief.provider, counter: counter.price,
        });
        await pause(900);
        current = await progress();
      }
      if (current.done || current.initial === undefined || current.counter === undefined) continue;
      if (current.final === undefined) {
        const closing = await priceDealStep(brief, 'final', current.counter);
        rules = rules || closing.rules;
        await ctx.runMutation(makeFunctionReference<'mutation', { campaign: string; provider: string; final: number }, null>('coordination:commitDealFinal'), {
          campaign: brief.campaign, provider: brief.provider, final: closing.price,
        });
        await pause(900);
        current = await progress();
      }
      if (current.done || current.initial === undefined || current.counter === undefined || current.final === undefined) continue;
      await ctx.runMutation(makeFunctionReference<'mutation', {
        campaign: string; provider: string; initial: number; counter: number; final: number; rules?: boolean;
      }, null>('coordination:commitDeal'), {
        campaign: brief.campaign, provider: brief.provider, initial: current.initial, counter: current.counter, final: current.final, ...(rules ? { rules: true } : {}),
      });
    }
    return null;
  },
});
