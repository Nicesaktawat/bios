import Link from 'next/link';
import type { ReactNode } from 'react';
import type { NetworkView } from '@bios/backend/network';
import { money } from './ui';

type Campaign = NetworkView['campaigns'][number];
type Offer = Campaign['offered'][number];

/** The offer this member joined, or else the best open one. */
function currentOffer(campaign: Campaign | undefined, offers: Offer[]) {
  return offers.find(offer => offer.id === campaign?.mine?.offer) ?? offers.find(offer => offer.deadline > Date.now());
}

function dealStatus(campaign: Campaign | undefined, offer: Offer | undefined, provider: boolean) {
  if (!campaign) return 'Waiting for service requests';
  // Other members' bookings say nothing about this member.
  if (provider ? campaign.confirmed > 0 && !offer : campaign.mine?.status === 'Confirmed') return 'Agreement confirmed';
  if (campaign.mine?.status === 'Committed') return 'Your place is reserved';
  if (offer) return 'Group price ready';
  if (campaign.closesAt <= Date.now()) return 'Campaign closed';
  if (campaign.dealing) return 'Dealing';
  return campaign.interested >= 2 ? 'No group discount yet' : 'Waiting for the group';
}

function dealTrail(campaign: Campaign | undefined, offer: Offer | undefined) {
  if (!campaign) return [];
  const priced = campaign.timeline.filter(item => item.price !== undefined && (item.type === 'Quote' || item.type === 'Counter'));
  const scoped = offer ? priced.filter(item => item.id === offer.id || item.id.startsWith(`${offer.id}/`)) : priced.slice(-3);
  return scoped.map(item => ({
    id: item.id,
    label: item.type === 'Counter' ? 'Counter' : item.id.endsWith('/initial') ? 'Quote' : 'Final',
    price: item.price!,
  }));
}

export function CampaignFlow({ campaign, offers = [], review, provider = false, onCancel, cancelDisabled = false, noLab = false }: {
  campaign?: Campaign; offers?: Offer[]; review?: ReactNode; provider?: boolean; onCancel?: () => void; cancelDisabled?: boolean; noLab?: boolean;
}) {
  const offer = currentOffer(campaign, offers);
  const status = dealStatus(campaign, offer, provider);
  const dealing = Boolean(campaign?.dealing);
  const saved = offer ? Math.round((1 - offer.price / offer.standard) * 100) : 0;
  const trail = dealing ? dealTrail(campaign, offer) : [];
  const orbLabel = trail.length ? trail.map(item => `${item.label} ${money(item.price)}`).join(', ') : dealing ? 'Agents negotiating' : undefined;

  return <section className="deal-stage" aria-label="Deal" data-state={dealing ? 'dealing' : offer ? 'ready' : 'idle'}>
    <div className={`deal-orb ${dealing ? 'is-dealing' : ''} ${offer ? 'is-ready' : ''}`} aria-label={orbLabel}>
      {dealing ? (trail.length > 0 ? <ol className="deal-trail">
        {trail.map(item => <li key={item.id}><span>{item.label}</span> {money(item.price)}</li>)}
      </ol> : <p className="deal-trail">Negotiating</p>) : null}
    </div>
    <p className="deal-status" role="status">{status}</p>
    {status === 'No group discount yet' && <p className="muted">{noLab ? 'No lab serves this place and time yet. Cancel and choose another one.' : 'No lab can offer this group a lower price yet. More members or a higher budget can help.'}</p>}
    {offer && <p className="deal-price">{money(offer.price)}</p>}
    {offer && saved > 0 && <p className="muted">List price <s>{money(offer.standard)}</s> · {saved}% less</p>}
    {offer && <small className="muted">Testnet demo price</small>}
    {offer?.rules && <small className="muted">Set by fixed rules, because the AI agents were unavailable.</small>}
    {review}
    {onCancel && <button type="button" className="button secondary deal-cancel" disabled={cancelDisabled} onClick={onCancel}>Cancel</button>}
  </section>;
}

const steps = ['Get a group price', 'Lab publishes the price', 'You reserve the money', 'Group fills and the lab signs', 'Pay and show your QR code'];

/** Where this member is, and who has to act next. */
export function MemberSteps({ campaign, offers, autopilot = false }: { campaign: Campaign; offers: Offer[]; autopilot?: boolean }) {
  const { mine } = campaign;
  if (!mine) return null;
  const offer = currentOffer(campaign, offers);
  const missing = offer ? Math.max(0, offer.threshold - offer.committed - offer.confirmed) : 0;
  const [current, next]: [number, ReactNode] =
    mine.status === 'Confirmed' ? [4, <>Your turn: <Link className="inline-link" href="/agreements">open Bookings</Link> to pay and get your QR code.</>]
    : mine.status === 'Committed' ? [3, missing ? `Waiting for ${missing} more member${missing > 1 ? 's' : ''} to reserve.` : `Waiting for ${offer?.providerName ?? 'the lab'} to close the group and sign.`]
    : !offer ? [0, campaign.dealing ? 'The agents are negotiating. Nothing to do yet.'
      : campaign.interested >= 2 ? 'Waiting for a lab that can offer a group price. Nothing to do yet.' : 'Waiting for more members. Nothing to do yet.']
    : !offer.chain ? [1, `Waiting for ${offer.providerName} to publish the price. Nothing to do yet.`]
    : offer.price > mine.budget ? [2, 'This price is above your budget. Cancel and join again to change it.']
    : autopilot ? [2, 'Your agent does this step. See its status above, or pause it to reserve yourself.']
    : [2, 'Your turn: press Review to reserve your place.'];
  return <section className="member-steps" aria-label="Your next step">
    <p><b>{next}</b></p>
    <ol>{steps.map((label, index) => <li key={label} data-state={index < current ? 'done' : index === current ? 'current' : 'later'} aria-current={index === current ? 'step' : undefined}>
      <span>{label}</span>{index < current && <span className="sr-only"> (done)</span>}
    </li>)}</ol>
    <small className="member-steps-now">Step {current + 1} of {steps.length} · {steps[current]}</small>
  </section>;
}
