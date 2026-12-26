import { z } from 'zod';
import type { NetworkView } from './network';
import { chooseAction, openAIConfigured } from './openai';

export const reviewInput = z.object({ campaign: z.string().min(1).max(120), role: z.enum(['provider', 'collective', 'personal']), consent: z.literal(true) }).strict();
type Review = z.infer<typeof reviewInput>;
const outputs = {
  wait: 'Wait for more compatible requests.',
  compare: 'Compare the current quotes and their thresholds.',
  approval: 'Review the exact terms before approving.',
  confirm: 'Review the committed bookings before confirming.',
} as const;

export async function networkReview(view: NetworkView, input: Review) {
  const provider = input.role === 'provider';
  const campaign = view.campaigns.find(item => item.id === input.campaign);
  if (!view.agent?.active || !campaign || !campaign.rfq ||
      (provider ? view.agent.role !== 'provider' : view.agent.role !== 'personal' || !campaign.mine)) throw new Error('Agent review unavailable.');
  const live = campaign.offered.filter(item => item.deadline > Date.now());
  const eligible = live.some(item => item.confirmed + item.committed >= item.threshold && item.committed > 0);
  const choices: [keyof typeof outputs, ...(keyof typeof outputs)[]] = provider
    ? [eligible ? 'confirm' : 'wait']
    : [!live.length ? 'wait' : input.role === 'personal' ? 'approval' : 'compare'];
  const enabled = openAIConfigured();
  const action = enabled ? await chooseAction(choices,
    `You are the ${input.role} agent for one BIOS lab campaign. Select a review action. You cannot change records, approve or book services.`,
    {
      interested: campaign.interested, committed: campaign.committed, confirmed: campaign.confirmed,
      offers: live.map(offer => ({ priceMinorUnits: offer.price, capacity: offer.capacity, threshold: offer.threshold, committed: offer.committed })),
      ...(provider && view.policy ? { policy: { minimum: view.policy.minimum, capacity: view.policy.capacity } } : {}),
    }) : choices[0];
  return { text: outputs[action], simulated: !enabled };
}
