import { z } from 'zod';
import { openAIConfigured, openAIJson } from './openai';
import { dealProgress, highestGroupPrice, openNegotiations, pendingDeals, recordDeal, recordDealCounter, recordDealFinal, recordDealOpening, ruleDeal, type DealBrief, type DealResult, type NetworkState, type Talk } from './network';

const turnReply = z.object({ priceBaht: z.number().positive().max(10000), message: z.string().default(''), accept: z.boolean().default(false) }).strict();
const toMinor = (baht: number) => Math.round(baht * 100);
const toBaht = (minor: number) => minor / 100;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const ROUNDS = 3;
/** A bigger group bargains harder. Both numbers are discounts from the list price. */
const aim = (size: number) => size >= 10 ? { open: 0.4, goal: 0.3 } : size >= 5 ? { open: 0.35, goal: 0.24 } : size >= 3 ? { open: 0.3, goal: 0.18 } : { open: 0.25, goal: 0.13 };

const style = 'Reply with JSON {"message": string, "priceBaht": number, "accept": boolean}. '
  + 'message is one short sentence, at most 25 words, that argues for your side and answers the last argument. '
  + 'Never write a number, a price, a limit or a currency in message. The screen shows your price next to it. '
  + 'Set accept to true only if you take the other side\'s last price.';
const prompts = {
  provider: `You are the clinic's sales agent and you bargain with the agent of a group of customers. ${style} `
    + 'Open at or just below the list price. Give ground in small steps and only for a reason, such as free capacity. Give a larger group a clearly lower price, and move towards the group in every round. Never go below your private minimum, and never say that you have one.',
  collective: `You are the buying agent for a group of customers and you bargain with a clinic's agent. ${style} `
    + 'You want a real discount because the clinic fills many places at once. Open at openingBaht or lower, then raise your offer in small steps towards goalBaht. Accept a price at or below goalBaht. Never go above your private ceiling, and never say that you have one.',
};
const fallbackText = { provider: 'This is what we can do for a group of this size.', collective: 'We bring the whole group at once, so we expect a better price.' };

/** A number in the text could give away a private limit, so such a line is replaced. */
function safeText(role: Talk['role'], message: string) {
  const text = message.replace(/\s+/g, ' ').trim();
  return !text || /\d/.test(text) ? fallbackText[role] : text.slice(0, 200);
}

/** The agents argue in turns. The code, not the model, keeps every price inside the limits of both sides. */
async function askAgents(brief: DealBrief): Promise<DealResult> {
  const ceiling = Math.min(highestGroupPrice(brief.standard), brief.budgetCeiling);
  const { open, goal } = aim(brief.groupSize);
  const opening = Math.min(ceiling, brief.standard * (1 - open));
  const target = Math.min(ceiling, brief.standard * (1 - goal));
  const talk: Talk[] = [];
  const say = (role: Talk['role'], price: number, message: string) => { talk.push({ role, price, text: safeText(role, message) }); };
  let ask = brief.standard;
  let bid = 0;
  let final = 0;
  const turn = (role: Talk['role'], round: number, limit: object) => openAIJson(prompts[role], {
    service: 'Metabolic baseline panel', groupSize: brief.groupSize, listPriceBaht: toBaht(brief.standard), round, lastRound: round === ROUNDS, ...limit,
    talk: talk.map(line => ({ from: line.role === 'provider' ? 'clinic' : 'group', priceBaht: toBaht(line.price), message: line.text })),
  }, turnReply, 300);

  for (let round = 1; round <= ROUNDS && !final; round++) {
    const lab = await turn('provider', round, { privateMinimumBaht: toBaht(brief.minimum), freeCapacity: brief.capacity });
    ask = clamp(toMinor(lab.priceBaht), brief.minimum, ask);
    if (bid >= brief.minimum && (lab.accept || ask <= bid)) {
      say('provider', final = bid, lab.accept ? lab.message : 'Agreed. We take the price of the group.');
      break;
    }
    say('provider', ask, lab.message);
    const group = await turn('collective', round, { privateCeilingBaht: toBaht(ceiling), openingBaht: toBaht(opening), goalBaht: toBaht(target) });
    const offered = clamp(toMinor(group.priceBaht), Math.max(100, bid), round === 1 ? Math.max(100, Math.floor(opening)) : ceiling);
    if (ask <= ceiling && ((group.accept && (round > 1 || ask <= target)) || offered >= ask)) say('collective', final = ask, group.accept ? group.message : 'Agreed. The group takes this price.');
    else say('collective', bid = Math.min(offered, ask), group.message);
  }
  if (!final) {
    final = clamp(Math.floor((ask + bid) / 200) * 100, brief.minimum, ceiling);
    say('provider', final, final === bid ? 'Agreed. We take the price of the group.' : 'This is our final price for the group.');
  }
  const first = (role: Talk['role']) => talk.find(line => line.role === role)!.price;
  return { campaign: brief.campaign, provider: brief.provider, initial: first('provider'), counter: first('collective'), final, talk };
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
  if (current.done) return;
  const result = await negotiateDeal(brief);
  if (current.initial === undefined) {
    await write(state => recordDealOpening(state, { campaign: brief.campaign, provider: brief.provider, initial: result.initial }, Date.now()));
    await pause(900);
    current = await progress();
  }
  if (current.done) return;
  if (current.counter === undefined) {
    await write(state => recordDealCounter(state, { campaign: brief.campaign, provider: brief.provider, counter: result.counter }, Date.now()));
    await pause(900);
    current = await progress();
  }
  if (current.done || current.initial === undefined || current.counter === undefined) return;
  if (current.final === undefined) {
    await write(state => recordDealFinal(state, { campaign: brief.campaign, provider: brief.provider, final: result.final }, Date.now()));
    await pause(900);
    current = await progress();
  }
  if (current.done || current.initial === undefined || current.counter === undefined || current.final === undefined) return;
  await write(state => recordDeal(state, result, Date.now()));
}
