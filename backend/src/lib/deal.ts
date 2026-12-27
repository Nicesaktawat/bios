import { z } from 'zod';
import { openAIConfigured, openAIJson } from './openai';
import { dealProgress, highestGroupPrice, openNegotiations, pendingDeals, recordDeal, recordDealCounter, recordDealFinal, recordDealOpening, ruleDeal, type DealBrief, type DealResult, type NetworkState } from './network';

const priceReply = z.object({ priceBaht: z.number().positive().max(10000) }).strict();
const toMinor = (baht: number) => Math.round(baht * 100);
const toBaht = (minor: number) => minor / 100;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function askAgents(brief: DealBrief): Promise<DealResult> {
  const shared = {
    service: 'Metabolic baseline panel',
    currency: 'THB',
    groupSize: brief.groupSize,
    threshold: brief.threshold,
    listPriceBaht: toBaht(brief.standard),
  };
  const highestGroupPriceBaht = toBaht(Math.min(highestGroupPrice(brief.standard), brief.budgetCeiling));
  const opening = await askOpening(brief, shared);
  const counter = await askCounter(brief, shared, opening);
  const closing = await askFinal(brief, shared, highestGroupPriceBaht, counter);
  return {
    campaign: brief.campaign, provider: brief.provider,
    initial: toMinor(opening), counter: toMinor(counter), final: toMinor(closing),
  };
}

async function askOpening(brief: DealBrief, shared: Record<string, unknown>) {
  const opening = await openAIJson(
    'You are the clinic provider agent. Reply with JSON {"priceBaht": number}. Open at the public list price unless capacity is tight. Do not go below the private minimum or above list.',
    { ...shared, minimumBaht: toBaht(brief.minimum), capacity: brief.capacity },
    priceReply,
  );
  return opening.priceBaht;
}

async function askCounter(brief: DealBrief, shared: Record<string, unknown>, openingBaht: number) {
  const counter = await openAIJson(
    'You are the collective demand agent. Reply with JSON {"priceBaht": number}. You buy for the whole group and want a real discount, so ask for less than the opening price: about 10% less for 2 members, 20% less for 5, and 30% less for 10 or more. Do not exceed the budget ceiling.',
    { ...shared, budgetCeilingBaht: toBaht(brief.budgetCeiling), openingBaht },
    priceReply,
  );
  return counter.priceBaht;
}

async function askFinal(brief: DealBrief, shared: Record<string, unknown>, highestGroupPriceBaht: number, counterBaht: number) {
  const closing = await openAIJson(
    'You are the clinic provider agent. Reply with JSON {"priceBaht": number}. Answer the collective counter with a final group quote between the private minimum and the highest group price. The list price is for single customers, so never quote it to a group. If the counter is at or above your private minimum, stay close to it. A larger group gets a lower price.',
    { ...shared, minimumBaht: toBaht(brief.minimum), highestGroupPriceBaht, capacity: brief.capacity, counterBaht },
    priceReply,
  );
  return closing.priceBaht;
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

export async function priceDealStep(brief: DealBrief, step: 'opening' | 'counter' | 'final', previous?: number) {
  const fallback = ruleDeal(brief);
  const priced = step === 'opening' ? fallback.initial : step === 'counter' ? fallback.counter : fallback.final;
  if (!openAIConfigured()) return { price: priced, rules: true };
  const shared = {
    service: 'Metabolic baseline panel',
    currency: 'THB',
    groupSize: brief.groupSize,
    threshold: brief.threshold,
    listPriceBaht: toBaht(brief.standard),
  };
  try {
    if (step === 'opening') return { price: toMinor(await askOpening(brief, shared)), rules: false };
    if (step === 'counter') return { price: toMinor(await askCounter(brief, shared, toBaht(previous ?? brief.standard))), rules: false };
    return { price: toMinor(await askFinal(brief, shared, toBaht(Math.min(highestGroupPrice(brief.standard), brief.budgetCeiling)), toBaht(previous ?? brief.standard))), rules: false };
  } catch (error) {
    console.warn('Agents unavailable, using fixed price rules:', error instanceof Error ? error.message : 'unknown error');
    return { price: priced, rules: true };
  }
}

export async function settleLiveDeals(read: () => NetworkState, write: (update: (state: NetworkState) => void) => void) {
  write(state => openNegotiations(state, Date.now()));
  for (const brief of pendingDeals(read(), Date.now())) {
    await streamDeal(brief, read, write);
  }
}

export async function streamDeal(
  brief: DealBrief,
  read: () => NetworkState | Promise<NetworkState>,
  write: (update: (state: NetworkState) => void) => void | Promise<void>,
) {
  const progress = async () => dealProgress(await read(), brief.campaign, brief.provider, Date.now());
  let current = await progress();
  let rules = false;
  if (current.done) return;
  if (current.initial === undefined) {
    const opening = await priceDealStep(brief, 'opening');
    rules = opening.rules;
    await write(state => recordDealOpening(state, { campaign: brief.campaign, provider: brief.provider, initial: opening.price }, Date.now()));
    await pause(900);
    current = await progress();
  }
  if (current.done) return;
  if (current.counter === undefined) {
    const counter = await priceDealStep(brief, 'counter', current.initial);
    rules = rules || counter.rules;
    await write(state => recordDealCounter(state, { campaign: brief.campaign, provider: brief.provider, counter: counter.price }, Date.now()));
    await pause(900);
    current = await progress();
  }
  if (current.done || current.initial === undefined || current.counter === undefined) return;
  if (current.final === undefined) {
    const closing = await priceDealStep(brief, 'final', current.counter);
    rules = rules || closing.rules;
    await write(state => recordDealFinal(state, { campaign: brief.campaign, provider: brief.provider, final: closing.price }, Date.now()));
    await pause(900);
    current = await progress();
  }
  if (current.done || current.initial === undefined || current.counter === undefined || current.final === undefined) return;
  await write(state => recordDeal(state, {
    campaign: brief.campaign, provider: brief.provider, initial: current.initial!, counter: current.counter!, final: current.final!, ...(rules ? { rules: true } : {}),
  }, Date.now()));
}
