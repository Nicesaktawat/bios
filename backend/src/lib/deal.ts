import { z } from 'zod';
import { openAIConfigured, openAIJson } from './openai';
import { highestGroupPrice, openNegotiations, pendingDeals, recordDeal, ruleDeal, type DealBrief, type DealResult, type NetworkState } from './network';

const priceReply = z.object({ priceBaht: z.number().positive().max(10000) }).strict();
const toMinor = (baht: number) => Math.round(baht * 100);
const toBaht = (minor: number) => minor / 100;

async function askAgents(brief: DealBrief): Promise<DealResult> {
  const shared = {
    service: 'Metabolic baseline panel',
    currency: 'THB',
    groupSize: brief.groupSize,
    threshold: brief.threshold,
    listPriceBaht: toBaht(brief.standard),
  };
  const highestGroupPriceBaht = toBaht(Math.min(highestGroupPrice(brief.standard), brief.budgetCeiling));
  const opening = await openAIJson(
    'You are the clinic provider agent. Reply with JSON {"priceBaht": number}. Open at the public list price unless capacity is tight. Do not go below the private minimum or above list.',
    { ...shared, minimumBaht: toBaht(brief.minimum), capacity: brief.capacity },
    priceReply,
  );
  const counter = await openAIJson(
    'You are the collective demand agent. Reply with JSON {"priceBaht": number}. You buy for the whole group and want a real discount, so ask for less than the opening price: about 10% less for 2 members, 20% less for 5, and 30% less for 10 or more. Do not exceed the budget ceiling.',
    { ...shared, budgetCeilingBaht: toBaht(brief.budgetCeiling), openingBaht: opening.priceBaht },
    priceReply,
  );
  const closing = await openAIJson(
    'You are the clinic provider agent. Reply with JSON {"priceBaht": number}. Answer the collective counter with a final group quote between the private minimum and the highest group price. The list price is for single customers, so never quote it to a group. If the counter is at or above your private minimum, stay close to it. A larger group gets a lower price.',
    { ...shared, minimumBaht: toBaht(brief.minimum), highestGroupPriceBaht, capacity: brief.capacity, counterBaht: counter.priceBaht },
    priceReply,
  );
  return {
    campaign: brief.campaign, provider: brief.provider,
    initial: toMinor(opening.priceBaht), counter: toMinor(counter.priceBaht), final: toMinor(closing.priceBaht),
  };
}

/** Falls back to fixed rules, so a missing key or an OpenAI outage cannot leave a group without a price. */
export async function negotiateDeal(brief: DealBrief): Promise<DealResult> {
  if (!openAIConfigured()) return ruleDeal(brief);
  try { return await askAgents(brief); }
  catch (error) {
    console.warn('Agents unavailable, using fixed price rules:', error instanceof Error ? error.message : 'unknown error');
    return ruleDeal(brief);
  }
}

export async function settleLiveDeals(read: () => NetworkState, write: (update: (state: NetworkState) => void) => void) {
  write(state => openNegotiations(state, Date.now()));
  for (const brief of pendingDeals(read(), Date.now())) {
    const result = await negotiateDeal(brief);
    write(state => recordDeal(state, result, Date.now()));
  }
}
