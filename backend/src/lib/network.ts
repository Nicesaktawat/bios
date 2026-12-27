import { z } from 'zod';
import type { Account } from './model';

export const regions = ['Chiang Mai', 'Bangkok'] as const;
export const windows = ['Weekday mornings', 'Weekend mornings'] as const;
/** Each reason maps to one fixed public reason code in the escrow contract's dispute evidence. */
export const issueKinds = ['Service incomplete', 'Wrong service', 'Late delivery', 'Not delivered'] as const;
export const issueEvidence = ['Booking ticket', 'Receipt reference', 'Service checklist'] as const;
export const service = { id: 'metabolic-baseline', title: 'Metabolic baseline panel', currency: 'THB',
  items: ['Glucose', 'HbA1c', 'LDL', 'HDL', 'Creatinine'] } as const;
const id = z.string().min(1).max(120);
const price = z.number().int().min(100).max(1000000);
const quantity = z.number().int().min(1).max(100);
const consent = z.literal(true);
const wallet = z.string().regex(/^0x[0-9a-f]{40}$/i);
const bytes32 = z.string().regex(/^0x[0-9a-f]{64}$/i);
const chainId = z.string().regex(/^[1-9]\d{0,30}$/);
/** Encrypted in the sender's browser for one member. This store cannot read it. */
const sealed = z.string().regex(/^[\w-]+$/).max(6000);
const publicKey = z.string().regex(/^[\w-]{87}$/);
export const requestIdSchema = z.uuid();
export const policySchema = z.object({
  standard: price, minimum: price, capacity: quantity, threshold: quantity,
  region: z.enum(regions), windows: z.array(z.enum(windows)).min(1).max(2),
}).strict();

export const networkCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('connect') }).strict(),
  z.object({ type: z.literal('policy'), policy: policySchema }).strict(),
  z.object({ type: z.literal('join'), region: z.enum(regions), window: z.enum(windows), budget: price, consent, clinic: id.optional() }).strict(),
  z.object({ type: z.literal('withdraw'), campaign: id }).strict(),
  z.object({ type: z.literal('publish'), offer: id, chainOffer: chainId, wallet, consent }).strict(),
  z.object({ type: z.literal('approve'), offer: id, consent, wallet, commitment: chainId, publicKey }).strict(),
  z.object({ type: z.literal('confirm'), offer: id, consent,
    tickets: z.array(z.object({ demand: id, agreementId: bytes32, sealed }).strict()).min(1).max(100) }).strict(),
  z.object({ type: z.literal('deliver'), agreement: id, report: sealed }).strict(),
  z.object({ type: z.literal('complete'), agreement: id }).strict(),
  z.object({ type: z.literal('report'), agreement: id, reason: z.enum(issueKinds), evidence: z.enum(issueEvidence) }).strict(),
  z.object({ type: z.literal('respond'), agreement: id, response: z.enum(['Confirm terms', 'Offer a new appointment', 'Acknowledge the problem']) }).strict(),
  z.object({ type: z.literal('resolve'), agreement: id }).strict(),
]);
export type NetworkCommand = z.infer<typeof networkCommand>;
export type Policy = z.infer<typeof policySchema>;
type Region = typeof regions[number];
type Window = typeof windows[number];
export type Receipt = { hash: string; chainId: number; registry: string; block: string };
export type Agent = { id: string; owner: string; role: 'personal' | 'provider' | 'collective'; active: boolean; campaign?: string; registry?: Receipt };
/** What the member's wallet reserved, as claimed by their browser. The lab's browser checks it on chain before signing. */
export type Payment = { wallet: string; commitment: string; publicKey: string };
type Demand = { id: string; owner: string; campaign: string; budget: number; expiresAt: number; status: 'Interested' | 'Committed' | 'Confirmed' | 'Withdrawn'; offer?: string; approvedAt?: number; clinic?: string; payment?: Payment };
export type ClinicListing = { id: string; name: string; standard: number; threshold: number; region: Region; windows: Window[]; available: boolean };
export type Campaign = { id: string; agent: string; serviceId: typeof service.id; region: Region; window: Window; closesAt: number; rfq: boolean };
/** One line of the price talk between the lab's agent and the group's agent. The text never contains a number. */
export type Talk = { role: 'provider' | 'collective'; price: number; text: string };
export type Offer = { id: string; campaign: string; provider: string; providerName: string; price: number; standard: number; capacity: number; threshold: number; deadline: number; appointmentAt: number; round: number; rules?: boolean; talk?: Talk[]; chain?: { id: string; lab: string } };
export type Issue = { reason: typeof issueKinds[number]; evidence: typeof issueEvidence[number]; openedAt: number; response?: string; resolvedAt?: number };
export type Booking = {
  id: string; campaign: string; offer: string; member: string; provider: string; providerName: string;
  region: Region; window: Window; price: number; currency: 'THB'; cancellation: string;
  appointmentAt: number; approvedAt: number; confirmedAt: number;
  /** Links to the escrow. Payment status is always read from the chain. Missing on bookings made before escrow. */
  escrow?: { agreementId: string; lab: string; wallet: string; publicKey: string; ticket: string };
  status: 'Booked' | 'Delivered' | 'Completed'; result?: string; issue?: Issue; registry?: Receipt;
};
type Message = { id: string; campaign: string; role: Agent['role']; type: 'RFQ' | 'Quote' | 'Counter' | 'Booking'; at: number; provider?: string; price?: number };
type RequestRecord = { id: string; owner: string; payload: string };
export type NetworkState = {
  agents: Agent[]; policies: Array<Policy & { id: string; name?: string }>; campaigns: Campaign[]; demands: Demand[]; offers: Offer[];
  tickets: Booking[]; messages: Message[]; requests: RequestRecord[];
};
export type NetworkView = {
  agent: Omit<Agent, 'owner'> | null;
  policy: Policy | null;
  campaigns: Array<Campaign & {
    interested: number; committed: number; confirmed: number;
    /** A lab can still give this group a price. */
    dealing: boolean;
    offered: Array<Offer & { committed: number; confirmed: number; queue: Array<Payment & { id: string }> }>;
    mine?: { status: Demand['status']; offer?: string; budget: number; clinic?: string; payment?: Payment }; timeline: Array<Omit<Message, 'provider'>>;
  }>;
  tickets: Array<Omit<Booking, 'member' | 'provider'>>;
  clinics: ClinicListing[];
  pending: number;
};

const DAY = 86400000;
export const defaultPolicy: Policy = { standard: 150000, minimum: 100000, capacity: 20, threshold: 2, region: 'Chiang Mai', windows: [...windows] };
export const emptyNetwork = (): NetworkState => ({ agents: [], policies: [], campaigns: [], demands: [], offers: [], tickets: [], messages: [], requests: [] });
const activeDemand = (demand: Demand, now: number) => demand.status === 'Confirmed' || (demand.status !== 'Withdrawn' && demand.expiresAt > now);
const accepting = (demand: Demand, offer: Offer, now: number) => activeDemand(demand, now) && demand.offer === offer.id && demand.status === 'Committed';

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function counts(state: NetworkState, campaign: string, now: number) {
  return state.demands.filter(item => item.campaign === campaign && activeDemand(item, now));
}

function available(state: NetworkState, provider: string) {
  const limit = state.policies.find(item => item.id === provider)?.capacity ?? 0;
  return limit - state.tickets.filter(item => item.provider === provider && item.status !== 'Completed').length;
}

function provisionedPolicy(state: NetworkState, actor: Account) {
  const { id: _id, name: _name, ...policy } = state.policies.find(item => item.id === actor.id) ?? { id: actor.id, ...defaultPolicy };
  return policy;
}

function appointmentWindow(window: Window, deadline: number) {
  const date = new Date(deadline + DAY + 7 * 3600000);
  date.setUTCHours(1, 0, 0, 0); // 08:00 in Thailand
  while ((date.getUTCDay() === 0 || date.getUTCDay() === 6) !== (window === 'Weekend mornings')) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return date.getTime();
}

function fits(policy: Policy, campaign: Campaign) {
  return campaign.serviceId === service.id && campaign.region === policy.region && policy.windows.includes(campaign.window);
}

export type DealBrief = {
  campaign: string; provider: string; providerName: string; standard: number; minimum: number;
  capacity: number; threshold: number; groupSize: number; budgetCeiling: number; round: number;
};
/** `rules` marks a price that came from fixed rules because the model was unavailable. */
export type DealResult = { campaign: string; provider: string; initial: number; counter: number; final: number; rules?: boolean; talk?: Talk[] };

/** A group price must be at least 5% below the list price, in whole baht. Otherwise it is not a group price. */
export const highestGroupPrice = (standard: number) => Math.floor(standard * 0.95 / 100) * 100;

function negotiationContext(state: NetworkState, now: number) {
  const activeProviders = new Set(state.agents.filter(agent => agent.active && agent.role === 'provider').map(agent => agent.owner));
  const activeCollectives = new Set(state.agents.filter(agent => agent.active && agent.role === 'collective').map(agent => agent.id));
  return { activeProviders, activeCollectives };
}

export function openNegotiations(state: NetworkState, now: number) {
  const { activeProviders, activeCollectives } = negotiationContext(state, now);
  for (const campaign of state.campaigns) {
    if (campaign.closesAt <= now || !activeCollectives.has(campaign.agent)) continue;
    const eligible = counts(state, campaign.id, now);
    const budgets = eligible.filter(item => item.status === 'Interested').map(item => item.budget).sort((a, b) => b - a);
    if (!budgets.length) continue;
    if (!campaign.rfq) {
      campaign.rfq = true;
      state.messages.push({ id: `${campaign.id}/rfq`, campaign: campaign.id, role: 'collective', type: 'RFQ', at: now });
    }
    for (const policy of state.policies) {
      if (!activeProviders.has(policy.id)) continue;
      const previous = state.offers.filter(offer => offer.campaign === campaign.id && offer.provider === policy.id);
      const active = previous.filter(offer => offer.deadline > now).at(-1);
      if (!active) continue;
      const capacity = available(state, policy.id);
      const matches = fits(policy, campaign) && capacity >= policy.threshold;
      const honored = eligible.some(item => item.offer === active.id && ['Committed', 'Confirmed'].includes(item.status));
      const valid = matches && active.price >= policy.minimum && active.price <= highestGroupPrice(policy.standard) &&
        active.capacity <= capacity && active.threshold === policy.threshold;
      if (!honored && !valid) active.deadline = now;
    }
  }
}

export function pendingDeals(state: NetworkState, now: number): DealBrief[] {
  const { activeProviders, activeCollectives } = negotiationContext(state, now);
  const deals: DealBrief[] = [];
  for (const campaign of state.campaigns) {
    if (campaign.closesAt <= now || !campaign.rfq || !activeCollectives.has(campaign.agent)) continue;
    const eligible = counts(state, campaign.id, now);
    for (const policy of state.policies) {
      if (!activeProviders.has(policy.id)) continue;
      // Members who chose another clinic cannot join this one, so they do not count.
      const budgets = eligible.filter(item => item.status === 'Interested' && (!item.clinic || item.clinic === policy.id)).map(item => item.budget).sort((a, b) => b - a);
      const previous = state.offers.filter(offer => offer.campaign === campaign.id && offer.provider === policy.id);
      if (previous.some(offer => offer.deadline > now)) continue;
      const capacity = available(state, policy.id);
      const ceiling = budgets[policy.threshold - 1];
      if (!fits(policy, campaign) || capacity < policy.threshold || ceiling === undefined || ceiling < policy.minimum) continue;
      if (policy.minimum > highestGroupPrice(policy.standard)) continue; // this lab cannot give a discount
      deals.push({
        campaign: campaign.id, provider: policy.id, providerName: policy.name ?? 'Clinic',
        standard: policy.standard, minimum: policy.minimum, capacity, threshold: policy.threshold,
        groupSize: budgets.length, budgetCeiling: ceiling, round: previous.length + 1,
      });
    }
  }
  return deals;
}

const clampPrice = (value: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(value)));

function openDeal(state: NetworkState, campaignId: string, provider: string, now: number) {
  const campaign = state.campaigns.find(item => item.id === campaignId);
  const policy = state.policies.find(item => item.id === provider);
  if (!campaign || !policy || campaign.closesAt <= now) return;
  if (state.offers.some(offer => offer.campaign === campaignId && offer.provider === provider && offer.deadline > now)) return;
  const brief = pendingDeals(state, now).find(item => item.campaign === campaignId && item.provider === provider);
  if (!brief) return;
  const previous = state.offers.filter(offer => offer.campaign === campaign.id && offer.provider === policy.id);
  const id = `${campaign.id}/${policy.id}/${previous.length + 1}`;
  return { campaign, policy, brief, id, initialId: `${id}/initial`, counterId: `${id}/counter` };
}

export function dealProgress(state: NetworkState, campaign: string, provider: string, now: number) {
  const open = openDeal(state, campaign, provider, now);
  if (!open) return { done: true as const };
  const initial = state.messages.find(item => item.id === open.initialId)?.price;
  const counter = state.messages.find(item => item.id === open.counterId)?.price;
  const final = state.messages.find(item => item.id === open.id)?.price;
  return { done: false as const, initial, counter, final };
}

export function recordDealOpening(state: NetworkState, deal: Pick<DealResult, 'campaign' | 'provider' | 'initial'>, now: number) {
  const open = openDeal(state, deal.campaign, deal.provider, now);
  if (!open || state.messages.some(item => item.id === open.initialId)) return;
  const initial = clampPrice(deal.initial, open.policy.minimum, open.policy.standard);
  state.messages.push({ id: open.initialId, campaign: open.campaign.id, provider: open.policy.id, role: 'provider', type: 'Quote', at: now, price: initial });
}

export function recordDealCounter(state: NetworkState, deal: Pick<DealResult, 'campaign' | 'provider' | 'counter'>, now: number) {
  const open = openDeal(state, deal.campaign, deal.provider, now);
  if (!open || !state.messages.some(item => item.id === open.initialId) || state.messages.some(item => item.id === open.counterId)) return;
  const counter = clampPrice(deal.counter, 100, Math.min(open.brief.budgetCeiling, open.policy.standard));
  state.messages.push({ id: open.counterId, campaign: open.campaign.id, provider: open.policy.id, role: 'collective', type: 'Counter', at: now, price: counter });
}

export function recordDealFinal(state: NetworkState, deal: Pick<DealResult, 'campaign' | 'provider' | 'final'>, now: number) {
  const open = openDeal(state, deal.campaign, deal.provider, now);
  if (!open || !state.messages.some(item => item.id === open.counterId) || state.messages.some(item => item.id === open.id)) return;
  const final = clampPrice(deal.final, open.policy.minimum, Math.min(highestGroupPrice(open.policy.standard), open.brief.budgetCeiling));
  state.messages.push({ id: open.id, campaign: open.campaign.id, provider: open.policy.id, role: 'provider', type: 'Quote', at: now, price: final });
}

export function recordDeal(state: NetworkState, deal: DealResult, now: number) {
  const open = openDeal(state, deal.campaign, deal.provider, now);
  if (!open) return;
  recordDealOpening(state, deal, now);
  recordDealCounter(state, deal, now);
  recordDealFinal(state, deal, now);
  const final = state.messages.find(item => item.id === open.id)?.price;
  if (final === undefined) return;
  state.offers.push({
    id: open.id, campaign: open.campaign.id, provider: open.policy.id, providerName: open.brief.providerName, price: final, standard: open.policy.standard,
    capacity: open.brief.capacity, threshold: open.policy.threshold, deadline: open.campaign.closesAt,
    appointmentAt: appointmentWindow(open.campaign.window, open.campaign.closesAt), round: 2, ...(deal.rules ? { rules: true } : {}), ...(deal.talk?.length ? { talk: deal.talk.slice(0, 8) } : {}),
  });
}

/** A price from fixed rules, used when the model is unavailable and in tests. */
export function ruleDeal(brief: DealBrief): DealResult {
  const middle = Math.floor((brief.standard + brief.minimum) / 2);
  const final = brief.budgetCeiling >= middle ? middle : brief.minimum;
  const counter = Math.max(100, Math.min(final, Math.floor(brief.standard * 0.72)));
  return { campaign: brief.campaign, provider: brief.provider, initial: brief.standard, counter, final, rules: true };
}

export function settleRuleDeals(state: NetworkState, now: number) {
  openNegotiations(state, now);
  for (const brief of pendingDeals(state, now)) recordDeal(state, ruleDeal(brief), now);
}

export function reconcileNegotiations(state: NetworkState, now: number) {
  settleRuleDeals(state, now);
}

export function networkView(state: NetworkState, actor: Account, now: number): NetworkView {
  const provider = actor.role === 'provider';
  const policy = provider && state.policies.some(item => item.id === actor.id) ? provisionedPolicy(state, actor) : null;
  const agent = state.agents.find(item => item.owner === actor.id);
  const campaigns: NetworkView['campaigns'] = [];
  const deals = pendingDeals(state, now).filter(item => !provider || item.provider === actor.id);
  for (const campaign of state.campaigns) {
    const mine = state.demands.find(item => item.campaign === campaign.id && item.owner === actor.id && activeDemand(item, now));
    if (provider && (!campaign.rfq || ((!policy || !fits(policy, campaign)) && !state.offers.some(item => item.campaign === campaign.id && item.provider === actor.id)))) continue;
    if (!provider && !mine && campaign.closesAt <= now) continue;
    const demand = counts(state, campaign.id, now);
    // A member who chose a clinic never sees, reserves or pays another clinic's offer.
    const chosen = (clinic?: string) => !mine?.clinic || clinic === mine.clinic;
    const visibleOffers = state.offers.filter(item => item.campaign === campaign.id && (provider ? item.provider === actor.id : chosen(item.provider)));
    const entry: NetworkView['campaigns'][number] = {
      ...campaign, interested: demand.filter(item => item.status === 'Interested').length,
      committed: demand.filter(item => item.status === 'Committed').length,
      confirmed: demand.filter(item => item.status === 'Confirmed').length,
      dealing: deals.some(item => item.campaign === campaign.id),
      offered: visibleOffers.map(offer => {
        const queue = demand.filter(item => accepting(item, offer, now));
        const result: NetworkView['campaigns'][number]['offered'][number] = {
          ...offer, committed: queue.length, confirmed: demand.filter(item => item.offer === offer.id && item.status === 'Confirmed').length,
          queue: provider ? queue.flatMap(item => item.payment ? [{ id: item.id, ...item.payment }] : []) : [],
        };
        return result;
      }).sort((left, right) => left.price - right.price),
      timeline: (provider || mine ? state.messages.filter(item => item.campaign === campaign.id && (!item.provider || (provider ? item.provider === actor.id : chosen(item.provider)))) : [])
        .map(({ provider: _provider, ...message }) => message),
    };
    if (mine) entry.mine = { status: mine.status, budget: mine.budget, ...(mine.offer ? { offer: mine.offer } : {}), ...(mine.clinic ? { clinic: mine.clinic } : {}), ...(mine.payment ? { payment: mine.payment } : {}) };
    campaigns.push(entry);
  }
  const tickets = state.tickets.filter(item => (provider ? item.provider : item.member) === actor.id)
    .map(({ member: _member, provider: _provider, ...item }) => provider && item.result ? { ...item, result: 'submitted' } : item);
  const clinics = state.policies.map(item => ({
    id: item.id, name: item.name ?? 'Clinic', standard: item.standard, threshold: item.threshold, region: item.region, windows: item.windows,
    // Without a connected agent the clinic never answers, so a member would wait for nothing.
    available: state.agents.some(agent => agent.owner === item.id && agent.role === 'provider' && agent.active),
  }));
  return {
    agent: agent ? { id: agent.id, role: agent.role, active: agent.active, ...(agent.registry ? { registry: agent.registry } : {}) } : null,
    policy, campaigns: campaigns.reverse(), tickets: tickets.reverse(), clinics,
    pending: provider ? campaigns.filter(item => item.rfq && item.closesAt > now && !item.offered.some(offer => offer.deadline > now)).length : tickets.filter(item => item.status === 'Delivered').length,
  };
}

export function runNetwork(state: NetworkState, actor: Account, command: NetworkCommand, request: string, now: number) {
  const recorded = state.requests.find(item => item.id === request);
  if (recorded) {
    check(recorded.owner === actor.id && recorded.payload === JSON.stringify(command), 'Request ID is already in use.');
    return;
  }
  check(state.requests.length < 350, 'This prototype workspace is full.');
  mutateNetwork(state, actor, command, request, now);
  if (['connect', 'policy', 'join', 'withdraw', 'confirm', 'complete'].includes(command.type)) openNegotiations(state, now);
  state.requests.push({ id: request, owner: actor.id, payload: JSON.stringify(command) });
}

function mutateNetwork(state: NetworkState, actor: Account, command: NetworkCommand, request: string, now: number) {
  const provider = actor.role === 'provider';
  const agent = state.agents.find(item => item.owner === actor.id);
  if (command.type === 'connect') {
    if (agent) agent.active = true;
    else state.agents.push({ id: request, owner: actor.id, active: true, role: provider ? 'provider' : 'personal' });
    return;
  }
  check(agent?.active, 'Connect your agent first.');
  if (command.type === 'policy') {
    check(provider, 'Provider access required.');
    check(command.policy.minimum <= command.policy.standard && command.policy.threshold <= command.policy.capacity, 'Check pricing and capacity.');
    check(command.policy.minimum <= highestGroupPrice(command.policy.standard), 'Set the minimum at least 5% below the list price. Otherwise no group price is possible.');
    const { policy } = command;
    check(state.offers.every(offer => {
      const campaign = state.campaigns.find(item => item.id === offer.campaign);
      return offer.provider !== actor.id || offer.deadline <= now || !campaign || !state.demands.some(item => accepting(item, offer, now))
        || (fits(policy, campaign) && offer.price >= policy.minimum && offer.price <= policy.standard && policy.threshold <= offer.threshold);
    }), 'Members already reserved a place. Keep that price, place and time until the group is confirmed.');
    const index = state.policies.findIndex(item => item.id === actor.id);
    const next = { id: actor.id, name: actor.name, ...command.policy };
    if (index < 0) state.policies.push(next);
    else state.policies[index] = next;
    return;
  }
  if (command.type === 'join') {
    check(!provider && command.consent, 'Member authorization is required.');
    let campaign = state.campaigns.find(item => item.serviceId === service.id && item.region === command.region &&
      item.window === command.window && item.closesAt > now);
    if (!campaign) {
      campaign = { id: request, agent: `agent-${request}`, serviceId: service.id, region: command.region, window: command.window, closesAt: now + 7 * DAY, rfq: false };
      state.campaigns.push(campaign);
      state.agents.push({ id: campaign.agent, owner: `campaign/${campaign.id}`, role: 'collective', active: true, campaign: campaign.id });
    }
    check(!state.demands.some(item => item.owner === actor.id && item.campaign === campaign.id && activeDemand(item, now)), 'You already joined this campaign.');
    if (command.clinic) {
      const clinic = state.policies.find(item => item.id === command.clinic);
      check(clinic && fits(clinic, campaign), 'Choose an available clinic.');
    }
    state.demands.push({ id: request, owner: actor.id, campaign: campaign.id, budget: command.budget, expiresAt: campaign.closesAt, status: 'Interested',
      ...(command.clinic ? { clinic: command.clinic } : {}) });
    return;
  }
  if ('agreement' in command) {
    const booking = state.tickets.find(item => item.id === command.agreement && (provider ? item.provider : item.member) === actor.id);
    check(booking, 'Booking unavailable.');
    switch (command.type) {
      case 'deliver':
        check(provider && booking.status === 'Booked', 'Only the provider can mark this booking delivered.');
        check(booking.escrow, 'This booking was made before escrow payments.');
        booking.status = 'Delivered';
        booking.result = command.report;
        return;
      case 'complete':
        check(!provider && booking.status === 'Delivered' && (!booking.issue || booking.issue.resolvedAt), 'The member can confirm delivery after any issue is resolved.');
        booking.status = 'Completed';
        return;
      case 'report':
        check(!provider && !booking.issue, 'An issue already exists or this action is unavailable.');
        booking.issue = { reason: command.reason, evidence: command.evidence, openedAt: now };
        return;
      case 'respond':
        check(provider && booking.issue && !booking.issue.resolvedAt, 'No open issue to respond to.');
        booking.issue.response = command.response;
        return;
      case 'resolve':
        check(!provider && booking.issue?.response && !booking.issue.resolvedAt, 'Wait for the provider’s response.');
        booking.issue.resolvedAt = now;
        return;
    }
  }

  const offer = 'offer' in command ? state.offers.find(item => item.id === command.offer) : undefined;
  const campaign = state.campaigns.find(item => item.id === ('campaign' in command ? command.campaign : offer?.campaign));
  check(campaign && campaign.closesAt > now, 'Campaign closed or unavailable.');
  const eligible = counts(state, campaign.id, now);
  const mine = eligible.find(item => item.owner === actor.id);
  const message = (type: Message['type'], role: Agent['role'], providerId?: string, amount?: number) => {
    state.messages.push({ id: request, campaign: campaign.id, role, type, at: now,
      ...(providerId ? { provider: providerId } : {}), ...(amount !== undefined ? { price: amount } : {}) });
  };
  switch (command.type) {
    case 'withdraw':
      check(!provider && mine && mine.status !== 'Confirmed', 'A confirmed booking cannot be withdrawn here.');
      mine.status = 'Withdrawn';
      return;
    case 'publish':
      check(provider && offer?.provider === actor.id && offer.deadline > now, 'Review an active offer.');
      check(!offer.chain, 'This offer is already published.');
      offer.chain = { id: command.chainOffer, lab: command.wallet };
      return;
    case 'approve':
      check(!provider && mine?.status === 'Interested' && offer && offer.deadline > now && command.consent, 'Review an active offer.');
      check(offer.chain, 'The lab has not published this offer yet.');
      check(!mine.clinic || mine.clinic === offer.provider, 'You chose another clinic.');
      check(offer.price <= mine.budget, 'Offer exceeds your authorized budget.');
      check(eligible.filter(item => item.offer === offer.id && ['Committed', 'Confirmed'].includes(item.status)).length < offer.capacity, 'This offer is full.');
      check(!eligible.some(item => item.offer === offer.id && item.payment?.wallet.toLowerCase() === command.wallet.toLowerCase()), 'Another member already used this wallet for this offer.');
      Object.assign(mine, { offer: offer.id, status: 'Committed', approvedAt: now,
        payment: { wallet: command.wallet, commitment: command.commitment, publicKey: command.publicKey } });
      return;
    case 'confirm': {
      check(provider && offer?.provider === actor.id && offer.deadline > now && command.consent, 'Provider approval is required.');
      const chain = offer.chain;
      check(chain, 'Publish this offer first.');
      const policy = provisionedPolicy(state, actor);
      check(fits(policy, campaign) && offer.price >= policy.minimum && offer.price <= policy.standard, 'The offer conflicts with your current policy.');
      const queue = eligible.filter(item => accepting(item, offer, now));
      const booked = eligible.filter(item => item.offer === offer.id && item.status === 'Confirmed').length;
      check(queue.length > 0 && queue.length + booked >= Math.max(offer.threshold, policy.threshold), 'The booking threshold has not been reached.');
      check(queue.length <= available(state, actor.id) && queue.length + booked <= offer.capacity, 'There is insufficient capacity.');
      const signed = new Map(command.tickets.map(item => [item.demand, item]));
      check(command.tickets.length === queue.length && queue.every(item => signed.has(item.id) && item.payment), 'Review the latest booking queue before confirming.');
      for (const [index, item] of queue.entries()) {
        item.status = 'Confirmed';
        const ticket = signed.get(item.id)!;
        const { wallet, publicKey } = item.payment!;
        state.tickets.push({
          id: `${request}-${index}`, offer: offer.id, campaign: campaign.id, provider: actor.id, member: item.owner,
          providerName: actor.name, region: campaign.region, window: campaign.window, price: offer.price, currency: service.currency,
          cancellation: 'Full refund if you cancel at least 24 hours before the appointment and the lab has not started.',
          appointmentAt: offer.appointmentAt, approvedAt: item.approvedAt!, confirmedAt: now, status: 'Booked',
          escrow: { agreementId: ticket.agreementId, lab: chain.lab, wallet, publicKey, ticket: ticket.sealed },
        });
      }
      offer.deadline = now; // the contract closed the group too, so nobody else can join it
      message('Booking', 'provider', actor.id, offer.price);
      return;
    }
  }
}
