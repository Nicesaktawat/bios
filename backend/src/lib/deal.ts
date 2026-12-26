import { z } from 'zod';
import { openAIConfigured, openAIJson } from './openai';
import { openNegotiations, pendingDeals, recordDeal, type DealBrief, type DealResult, type NetworkState } from './network';

const priceReply = z.object({ priceBaht: z.number().positive().max(10000) }).strict();
const toMinor = (baht: number) => Math.round(baht * 100);
const toBaht = (minor: number) => minor / 100;

export async function negotiateDeal(brief: DealBrief): Promise<DealResult> {
  if (!openAIConfigured()) throw new Error('OpenAI is not configured.');
  const shared = {
    service: 'Metabolic baseline panel',
    currency: 'THB',
    groupSize: brief.groupSize,
    threshold: brief.threshold,
    listPriceBaht: toBaht(brief.standard),
  };
  const opening = await openAIJson(
    'You are the clinic provider agent. Reply with JSON {"priceBaht": number}. Open at the public list price unless capacity is tight. Do not go below the private minimum or above list.',
    { ...shared, minimumBaht: toBaht(brief.minimum), capacity: brief.capacity },
    priceReply,
  );
  const counter = await openAIJson(
    'You are the collective demand agent. Reply with JSON {"priceBaht": number}. Negotiate a group price from the pool size and the members’ budget ceiling. Do not exceed the budget ceiling.',
    { ...shared, budgetCeilingBaht: toBaht(brief.budgetCeiling), openingBaht: opening.priceBaht },
    priceReply,
  );
  const closing = await openAIJson(
    'You are the clinic provider agent. Reply with JSON {"priceBaht": number}. Answer the collective counter with a final group quote. Stay within the private minimum and list price. A larger group can receive a lower price.',
    { ...shared, minimumBaht: toBaht(brief.minimum), capacity: brief.capacity, counterBaht: counter.priceBaht },
    priceReply,
  );
  return {
    campaign: brief.campaign, provider: brief.provider,
    initial: toMinor(opening.priceBaht), counter: toMinor(counter.priceBaht), final: toMinor(closing.priceBaht),
  };
}

export async function settleLiveDeals(read: () => NetworkState, write: (update: (state: NetworkState) => void) => void) {
  write(state => openNegotiations(state, Date.now()));
  for (const brief of pendingDeals(read(), Date.now())) {
    const result = await negotiateDeal(brief);
    write(state => recordDeal(state, result, Date.now()));
  }
}
