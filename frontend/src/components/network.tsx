'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import Image from 'next/image';
import { useLiveQuery } from 'dexie-react-hooks';
import QRCode from 'qrcode';
import { Activity, ArrowRight, BadgeCheck, ChevronRight, FlaskConical, MapPin, Network, ScanLine, ShieldCheck, Ticket, Users } from 'lucide-react';
import { defaultPolicy, issueEvidence, issueKinds, regions, service, windows, type NetworkCommand, type NetworkView, type Policy } from '@bios/backend/network';
import { importSample, vault } from '@/lib/health';
import { Empty, Modal, money, SectionTitle, useUI } from './ui';
import { RegistryControl } from './registry';
import { CampaignFlow } from './campaign-flow';
const TicketScan = dynamic(() => import('./ticket-scan').then(mod => mod.TicketScan), { ssr: false });

export type RunNetwork = (command: NetworkCommand, success?: string) => Promise<boolean>;
type Props = { data: NetworkView; run: RunNetwork; busy: boolean; provider: boolean; account: string; demo: boolean; getToken?: () => Promise<string | null> };
type Campaign = NetworkView['campaigns'][number];
type Offer = Campaign['offered'][number];
type Booking = NetworkView['tickets'][number];
type CampaignSelection = Pick<Campaign, 'region' | 'window'>;
const thb = (amount: number) => money(amount / 100);
const appointment = (value: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' }).format(value) + ' · 08:00–12:00';

export function activeMemberCampaign(campaigns: NetworkView['campaigns']) {
  return campaigns.find(item => item.closesAt > Date.now() &&
    (item.mine?.status === 'Interested' || item.mine?.status === 'Committed'));
}

function AgentStatus({ data, busy, run, demo, getToken }: Props) {
  return <div className="panel network-agent">
    <span className="rail-icon"><Network size={17} /></span>
    <div><b>{data.agent?.role === 'provider' ? 'Provider Agent' : 'Network agent'}</b><small>{data.agent?.active ? 'Connected' : 'Offline'}</small></div>
    {data.agent?.active
      ? <RegistryControl kind="agent" id={data.agent.id} receipt={data.agent.registry} demo={demo} getToken={getToken} />
      : <button className="button primary" disabled={busy} onClick={() => void run({ type: 'connect' }, 'Agent connected.')}>Connect to network</button>}
  </div>;
}

export function JoinCampaign({ run, busy, onClose, onJoined, account, connect = false, clinic, region, window: preferredWindow }: Pick<Props, 'run' | 'busy' | 'account'> & {
  onClose: () => void; onJoined: (selection: CampaignSelection) => void; connect?: boolean;
  clinic?: string; region?: typeof regions[number]; window?: typeof windows[number];
}) {
  const profile = useLiveQuery(() => vault(account).questionnaires.get('profile'), [account], null);
  const [submitting, setSubmitting] = useState(false);
  const budget = Number(profile?.budget);
  const initialBudget = budget > 0 && budget <= 10000 ? budget : 1500;
  const description = `${connect ? 'BIOS will connect your network agent. ' : ''}Your agent uses your location, availability and budget to negotiate a quote.`;
  return <Modal title="Join a campaign" description={description} onClose={() => { if (!submitting) onClose(); }}>
    <form className="fields" key={initialBudget} onSubmit={async event => {
      event.preventDefault();
      if (busy || submitting) return;
      const fields = new FormData(event.currentTarget);
      const selection = { region: fields.get('region') as typeof regions[number], window: fields.get('window') as typeof windows[number] };
      setSubmitting(true);
      try {
        if (connect && !await run({ type: 'connect' }, 'Agent connected.')) return;
        const success = await run({ type: 'join', ...selection,
          budget: Math.round(Number(fields.get('budget')) * 100), consent: true, ...(clinic ? { clinic } : {}) }, 'Your agent is requesting quotes.');
        if (success) onJoined(selection);
      } finally { setSubmitting(false); }
    }}>
      <label>Location<select name="region" defaultValue={region}>{regions.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Availability<select name="window" defaultValue={preferredWindow}>{windows.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Budget (THB)<input required type="number" name="budget" min="1" max="10000" step="0.01" defaultValue={initialBudget} /></label>
      <button type="submit" className="button primary" disabled={busy || submitting}>{connect ? 'Connect and join' : 'Approve and join'}</button>
    </form>
  </Modal>;
}

function OfferRow({ offer, campaign, provider, canAct, showPrice, run, busy }: { offer: Offer; campaign: Campaign; canAct: boolean; showPrice?: boolean } & Pick<Props, 'provider' | 'run' | 'busy'>) {
  const [dialog, setDialog] = useState<'approve' | 'confirm'>();
  const [resultConsent, setResultConsent] = useState(false);
  const open = offer.deadline > Date.now();
  const title = dialog === 'approve' ? 'Approve offer' : 'Confirm bookings';
  const selectedQueue = offer.queue;
  return <div className="offer-row">
    <div><b>{offer.providerName}</b><small>{open ? `${offer.committed} committed` : 'Offer closed'}</small></div>
    {showPrice && <div><strong>{thb(offer.price)}</strong></div>}
    {canAct && open && <div className="actions">
      {!provider && campaign.mine?.status === 'Interested' && offer.price <= campaign.mine.budget && <button className="button primary" onClick={() => setDialog('approve')}>Review</button>}
      {provider && offer.committed > 0 && offer.committed + offer.confirmed >= offer.threshold &&
        <button className="button primary" onClick={() => setDialog('confirm')}>Review bookings</button>}
    </div>}
    {dialog && <Modal title={title} description={dialog === 'confirm' ? `Confirm ${selectedQueue.length} bookings at ${thb(offer.price)} each.` :
      `${offer.providerName} · ${thb(offer.price)} · ${appointment(offer.appointmentAt)}`} onClose={() => setDialog(undefined)}>
      {dialog === 'approve' && <label className="check"><input type="checkbox" checked={resultConsent} onChange={event => setResultConsent(event.target.checked)} />Allow synthetic result delivery</label>}
      <button className="button primary" disabled={busy} onClick={async () => {
        const command: NetworkCommand = dialog === 'approve' ? { type: 'approve', offer: offer.id, consent: true, shareResult: resultConsent } :
          { type: 'confirm', offer: offer.id, demandIds: selectedQueue, consent: true };
        if (await run(command, dialog === 'approve' ? 'Offer approved.' : 'Bookings confirmed.')) setDialog(undefined);
      }}>{dialog === 'approve' ? 'Approve terms' : 'Confirm bookings'}</button>
    </Modal>}
  </div>;
}

function CampaignCard({ campaign, data, run, busy, provider }: Props & { campaign: Campaign }) {
  const active = !!data.agent?.active;
  const open = campaign.closesAt > Date.now();
  const visibleOffers = campaign.offered.filter(item => item.deadline > Date.now() || item.id === campaign.mine?.offer);
  const allowed = active && (provider || Boolean(campaign.mine));
  return <article className="panel content-panel campaign-card">
    <div className="record-heading"><h2>{service.title}</h2></div>
    <p className="campaign-meta"><span><MapPin size={14} />{campaign.region}</span><span>{campaign.interested + campaign.committed + campaign.confirmed} in the pool</span></p>
    <CampaignFlow campaign={campaign} offers={visibleOffers} review={visibleOffers.length > 0 && <div className="flow-offers">
      {visibleOffers.map(offer => <OfferRow key={offer.id} offer={offer} campaign={campaign} provider={provider} canAct={allowed} showPrice={visibleOffers.length > 1} run={run} busy={busy} />)}
    </div>} />
    {!provider && campaign.mine && campaign.mine.status !== 'Confirmed' && open && <button className="button secondary" disabled={busy} onClick={() => void run({ type: 'withdraw', campaign: campaign.id }, 'Request withdrawn.')}>Withdraw</button>}
  </article>;
}

export function Campaigns(props: Props) {
  const [join, setJoin] = useState(false);
  const [selected, setSelected] = useState<string | CampaignSelection>();
  const campaigns = props.data.campaigns;
  const campaign = campaigns.find(item => typeof selected === 'string' ? item.id === selected :
    selected?.region === item.region && selected.window === item.window && Boolean(item.mine))
    ?? activeMemberCampaign(campaigns) ?? campaigns[0];
  return <>
    <SectionTitle title={props.provider ? 'Quote requests' : 'Campaigns'}>
      {!props.provider && <button className="button primary" disabled={!props.data.agent?.active} onClick={() => setJoin(true)}><Users size={16} /> Join campaign</button>}
    </SectionTitle>
    <AgentStatus {...props} />
    {props.provider && !props.data.policy && <Link className="button secondary" href="/provider/services">Set catalog rules <ChevronRight size={15} /></Link>}
    {campaigns.length > 1 && <div className="campaign-picker" role="group" aria-label="Choose a campaign">{campaigns.map(item =>
      <button key={item.id} type="button" className="button secondary" aria-pressed={campaign.id === item.id} onClick={() => setSelected(item.id)}>
        {item.region} · {item.window}
      </button>)}</div>}
    {campaign ? <CampaignCard key={campaign.id} campaign={campaign} {...props} /> : <div className="panel content-panel"><CampaignFlow /></div>}
    {join && <JoinCampaign account={props.account} run={props.run} busy={props.busy} onClose={() => setJoin(false)} onJoined={selection => { setSelected(selection); setJoin(false); }} />}
  </>;
}

export function Catalog(props: Props) {
  const policy = props.data.policy ?? defaultPolicy;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const next = { standard: Math.round(Number(fields.get('standard')) * 100), minimum: Math.round(Number(fields.get('minimum')) * 100),
      threshold: Number(fields.get('threshold')), capacity: Number(fields.get('capacity')), region: fields.get('region') as Policy['region'], windows: fields.getAll('windows') as Policy['windows'] };
    await props.run({ type: 'policy', policy: next }, 'Catalog updated.');
  }
  return <>
    <SectionTitle title="Service catalog" />
    <AgentStatus {...props} />
    <section className="panel content-panel"><div className="rail-heading"><FlaskConical size={17} /><h2>{service.title}</h2></div>
      <form className="fields" onSubmit={save}>
        <div className="two-fields">{(['standard', 'minimum'] as const).map(field =>
          <label key={field}>{field === 'standard' ? 'List price (THB)' : 'Minimum (THB)'}<input name={field} type="number" required min="1" max="10000" step="0.01" defaultValue={policy[field] / 100} /></label>)}</div>
        <div className="two-fields"><label>Capacity<input name="capacity" type="number" required min="1" max="100" defaultValue={policy.capacity} /></label>
          <label>Group minimum<input name="threshold" type="number" required min="1" max="100" defaultValue={policy.threshold} /></label></div>
        <label>Location<select name="region" defaultValue={policy.region}>{regions.map(value => <option key={value}>{value}</option>)}</select></label>
        <fieldset className="fields"><legend>Availability</legend>{windows.map(value =>
          <label className="check" key={value}><input name="windows" type="checkbox" value={value} defaultChecked={policy.windows.includes(value)} />{value}</label>)}</fieldset>
        <button className="button primary" type="submit" disabled={props.busy || !props.data.agent?.active}>Save rules</button>
      </form>
    </section>
  </>;
}

function TicketDialog({ booking, getToken, onClose }: { booking: Booking; getToken?: Props['getToken']; onClose: () => void }) {
  const [qr, setQr] = useState('');
  const [signature, setSignature] = useState('');
  const [state, setState] = useState('Signing ticket…');
  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(`${window.location.origin}/ticket/${booking.id}`, { margin: 1, width: 220 }).then(value => { if (active) setQr(value); });
    async function load() {
      try {
        const token = await getToken?.();
        const response = await fetch('/api/bios/ticket', {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ id: booking.id }),
        });
        const data = await response.json();
        if (active) {
          setState(response.ok ? 'BIOS-signed ticket' : data.error);
          if (response.ok) setSignature(data.ticket);
        }
      } catch { if (active) setState('Signature unavailable'); }
    }
    void load();
    return () => { active = false; };
  }, [booking.id, getToken]);
  return <Modal title="Booking ticket" description={`${booking.providerName} · ${appointment(booking.appointmentAt)}`} onClose={onClose}>
    <div className="booking-ticket">
      {qr && <Image src={qr} unoptimized width={220} height={220} alt="QR code to redeem this booking" />}
      <b>{thb(booking.price)} · Pay at lab</b><small>{booking.id}</small>
      <p>{booking.status === 'Booked' ? 'Show this QR at the lab to redeem.' : 'Redeemed'}</p>
      <p>{booking.cancellation}</p>
      <span className="badge">{booking.status === 'Booked' ? state : 'Redeemed'}</span>
      {signature && <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(signature)}`} download={`bios-ticket-${booking.id}.txt`} className="button secondary">Download signed ticket</a>}
    </div>
  </Modal>;
}

function BookingCard({ booking, provider, run, busy, account, demo, getToken }: Props & { booking: Booking }) {
  const [dialog, setDialog] = useState<'ticket' | 'issue'>();
  const unresolved = booking.issue && !booking.issue.resolvedAt;
  return <article id={booking.id} className="panel content-panel network-booking">
    <div className="record-heading"><h2>{service.title}</h2><span className="badge">{booking.status}</span></div>
    <p>{booking.providerName} · {appointment(booking.appointmentAt)}</p>
    <div className="campaign-meta"><span>{thb(booking.price)} · Pay at lab</span><span><ShieldCheck size={14} />Both parties approved</span></div>
    <div className="actions">
      <button className="button secondary" onClick={() => setDialog('ticket')}><Ticket size={16} /> View ticket</button>
      <RegistryControl kind="booking" id={booking.id} receipt={booking.registry} demo={demo} getToken={getToken} />
      {provider && booking.status === 'Booked' && <button className="button primary" disabled={busy} onClick={() => void run({ type: 'deliver', agreement: booking.id }, 'Delivery recorded.')}>Mark delivered</button>}
      {!provider && booking.status === 'Delivered' && !unresolved && <button className="button primary" disabled={busy} onClick={() => void run({ type: 'complete', agreement: booking.id }, 'Service completed.')}>Confirm delivery</button>}
      {!provider && booking.result && <button className="button secondary" onClick={async () => {
        try { await importSample(vault(account), booking.result); useUI.getState().notify('Result saved to Health Vault.'); }
        catch { useUI.getState().notify('Could not save the result.', true); }
      }}>Import demo result</button>}
      {!provider && !booking.issue && <button className="inline-link" onClick={() => setDialog('issue')}>Report issue <ChevronRight size={15} /></button>}
    </div>
    {booking.issue && <div className="dispute-box">
      <b>{booking.issue.reason}</b><p>{booking.issue.resolvedAt ? 'Resolved' : booking.issue.response ?? 'Waiting for provider response'}</p>
      <small>{booking.issue.evidence}</small>
      {provider && unresolved && <form className="inline-form" onSubmit={event => {
        event.preventDefault();
        const response = new FormData(event.currentTarget).get('response') as Extract<NetworkCommand, { type: 'respond' }>['response'];
        void run({ type: 'respond', agreement: booking.id, response }, 'Response sent.');
      }}>
        <select name="response" aria-label="Provider response">{['Confirm terms', 'Offer a new appointment', 'Acknowledge price mismatch'].map(value => <option key={value}>{value}</option>)}</select>
        <button className="button secondary" disabled={busy}>Respond</button>
      </form>}
      {!provider && unresolved && booking.issue.response && <button className="button secondary" disabled={busy} onClick={() => void run({ type: 'resolve', agreement: booking.id }, 'Issue resolved.')}>Mark resolved</button>}
    </div>}
    {dialog === 'ticket' && <TicketDialog booking={booking} getToken={getToken} onClose={() => setDialog(undefined)} />}
    {dialog === 'issue' && <Modal title="Report a service issue" description="Share an evidence category with the lab." onClose={() => setDialog(undefined)}>
      <form className="fields" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        if (await run({ type: 'report', agreement: booking.id, reason: fields.get('reason') as typeof issueKinds[number], evidence: fields.get('evidence') as typeof issueEvidence[number] }, 'Issue sent to the lab.')) setDialog(undefined);
      }}>
        <label>Reason<select name="reason">{issueKinds.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Evidence<select name="evidence">{issueEvidence.map(value => <option key={value}>{value}</option>)}</select></label>
        <button className="button primary" type="submit" disabled={busy}>Send report</button>
      </form>
    </Modal>}
  </article>;
}

export function Bookings({ issuesOnly = false, fulfillment = false, only, ...props }: Props & { issuesOnly?: boolean; fulfillment?: boolean; only?: string }) {
  const items = props.data.tickets.filter(item => (!only || item.id === only) && (!issuesOnly || item.issue) && (!fulfillment || item.status !== 'Completed'));
  const [scan, setScan] = useState(false);
  const attempted = useRef('');
  const notify = useUI(state => state.notify);
  const redeem = useCallback(async (id: string) => {
    const booking = props.data.tickets.find(item => item.id === id);
    if (!booking) {
      notify('This ticket is not for this clinic.', true);
      return false;
    }
    if (booking.status !== 'Booked') {
      notify('Ticket already redeemed.');
      setScan(false);
      return true;
    }
    const redeemed = await props.run({ type: 'deliver', agreement: id }, 'Ticket redeemed.');
    if (redeemed) setScan(false);
    return redeemed;
  }, [notify, props.data.tickets, props.run]);

  useEffect(() => {
    if (!only || !props.provider) return;
    const booking = props.data.tickets.find(item => item.id === only);
    if (!booking || booking.status !== 'Booked' || attempted.current === booking.id) return;
    attempted.current = booking.id;
    void redeem(booking.id);
  }, [only, props.data.tickets, props.provider, redeem]);

  return <>
    <SectionTitle title={only ? 'Booking ticket' : issuesOnly ? 'Service issues' : fulfillment ? 'Fulfillment' : 'Bookings'}>
      {fulfillment && props.provider && <button className="button primary" type="button" onClick={() => setScan(true)}><ScanLine size={16} /> Scan ticket</button>}
    </SectionTitle>
    {only && items[0] && <p className="muted">{items[0].status === 'Booked' ? (props.provider ? 'Redeeming ticket…' : 'Show this QR at the lab to redeem.') : 'Redeemed'}</p>}
    {items.length ? <div className="two-col">{items.map(booking => <BookingCard key={booking.id} booking={booking} {...props} />)}</div> :
      <Empty title={issuesOnly ? 'No open issues' : 'No bookings yet'} detail={issuesOnly ? 'Reports appear here.' : fulfillment ? 'Scan a member QR to redeem a booking.' : 'Confirmed offers become bookings.'} />}
    {scan && <TicketScan onScan={redeem} onClose={() => setScan(false)} />}
  </>;
}

export function ProviderHome(props: Props) {
  const campaign = props.data.campaigns.find(item => item.closesAt > Date.now()) ?? props.data.campaigns[0];
  const interested = campaign ? campaign.interested + campaign.committed + campaign.confirmed : 0;
  const offer = campaign?.offered[0];
  return <>
    <SectionTitle title="Provider workspace" />
    <AgentStatus {...props} />
    <section className="panel content-panel" aria-label="Agent negotiation progress">
      <CampaignFlow campaign={campaign} offers={campaign?.offered ?? []} />
      <p className="muted">{interested} in the interest pool{offer ? ` · ${thb(offer.price)} quoted` : ''}</p>
    </section>
    <div className="two-col">
      <Link className="panel content-panel network-link" href="/provider/negotiations"><Activity size={19} /><span>Quote requests</span><b>{props.data.pending}</b><ArrowRight size={15} /></Link>
      <Link className="panel content-panel network-link" href="/provider/fulfillment"><BadgeCheck size={19} /><span>Bookings to fulfill</span><b>{props.data.tickets.filter(item => item.status === 'Booked').length}</b><ArrowRight size={15} /></Link>
      <Link className="panel content-panel network-link" href="/provider/fulfillment"><ScanLine size={19} /><span>Scan ticket</span><ArrowRight size={15} /></Link>
    </div>
  </>;
}
