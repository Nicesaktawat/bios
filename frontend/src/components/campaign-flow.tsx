import type { ReactNode } from 'react';
import type { NetworkView } from '@bios/backend/network';
import { money } from './ui';

type Campaign = NetworkView['campaigns'][number];
type Offer = Campaign['offered'][number];

export function CampaignFlow({ campaign, offers = [], review }: { campaign?: Campaign; offers?: Offer[]; review?: ReactNode }) {
  const requests = (campaign?.interested ?? 0) + (campaign?.committed ?? 0) + (campaign?.confirmed ?? 0);
  const live = offers.filter(offer => offer.deadline > Date.now());
  const quote = live[0];
  const dealing = Boolean(campaign?.rfq && requests >= 2 && !quote && !campaign.confirmed);
  const waiting = Boolean(campaign && !quote && !campaign.confirmed && requests < 2);
  const status = campaign?.confirmed ? 'Agreement confirmed'
    : quote ? 'Group price ready'
    : dealing ? 'Dealing'
    : waiting ? 'Waiting for the group'
    : campaign ? 'Campaign closed' : 'Waiting for service requests';

  return <section className="deal-stage" aria-label="Deal" data-state={dealing ? 'dealing' : quote ? 'ready' : 'idle'}>
    <div className={`deal-orb ${dealing ? 'is-dealing' : ''} ${quote ? 'is-ready' : ''}`} aria-hidden="true" />
    <p className="deal-status" role="status">{status}</p>
    {quote && <p className="deal-price">{money(quote.price / 100)}</p>}
    {review}
  </section>;
}
