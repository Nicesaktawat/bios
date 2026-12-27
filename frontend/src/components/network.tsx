'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useLiveQuery } from 'dexie-react-hooks';
import { Activity, ArrowRight, BadgeCheck, ChevronRight, FlaskConical, MapPin, Network, ScanLine, ShieldCheck, Ticket, Users } from 'lucide-react';
import { defaultPolicy, issueEvidence, issueKinds, regions, service, windows, type NetworkCommand, type NetworkView, type Policy } from '@bios/backend/network';
import { agentHolds, agentLock, approveSlot } from '@/lib/agent-wallet';
import { vault } from '@/lib/health';
import { checkScannedPass, confirmGroup, deadlines, publishOffer, reserve, toUsdc, unreserve, usdcText } from '@/lib/escrow';
import { walletError } from '@/lib/wallet';
import { budgetOf, Empty, hasLab, MAX_PRICE, Modal, money, PRICE_UNITS, SectionTitle, toPrice, useUI } from './ui';
import { RegistryControl } from './registry';
import { CampaignFlow, MemberSteps } from './campaign-flow';
import { AgentTalk, AgentWalletPanel, useAgentWallet } from './agent-ui';
import { BalancePanel, dateTime, EscrowPanel, type Pass, PassDialog, useWalletAction, WalletStep } from './escrow-ui';
const TicketScan = dynamic(() => import('./ticket-scan').then(mod => mod.TicketScan), { ssr: false });

export type RunNetwork = (command: NetworkCommand, success?: string) => Promise<boolean>;
type Props = { data: NetworkView; run: RunNetwork; busy: boolean; provider: boolean; account: string; demo: boolean; getToken?: () => Promise<string | null> };
type Campaign = NetworkView['campaigns'][number];
type Offer = Campaign['offered'][number];
type Booking = NetworkView['tickets'][number];
type CampaignSelection = Pick<Campaign, 'region' | 'window'>;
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

export function JoinCampaign({ run, busy, onClose, onJoined, account, connect = false, clinic, joined = [] }: Pick<Props, 'run' | 'busy' | 'account'> & {
  onClose: () => void; onJoined: (selection: CampaignSelection) => void; connect?: boolean;
  clinic?: string; joined?: CampaignSelection[];
}) {
  const profile = useLiveQuery(() => vault(account).questionnaires.get('profile'), [account], null);
  const [submitting, setSubmitting] = useState(false);
  const initialBudget = budgetOf(profile?.budget);
  const [region, setRegion] = useState<typeof regions[number]>(regions[0]);
  const [window, setWindow] = useState<typeof windows[number]>(windows[0]);
  const already = joined.some(item => item.region === region && item.window === window);
  const description = `${connect ? 'BIOS will connect your network agent. ' : ''}Your agent uses your location, availability and budget to negotiate a quote.`;
  return <Modal title="Join a campaign" description={description} onClose={() => { if (!submitting) onClose(); }}>
    <form className="fields" key={initialBudget} onSubmit={async event => {
      event.preventDefault();
      if (busy || submitting || already) return;
      const fields = new FormData(event.currentTarget);
      const selection = { region, window };
      setSubmitting(true);
      try {
        if (connect && !await run({ type: 'connect' }, 'Agent connected.')) return;
        await approveSlot(account, selection); // joining by hand: the agent's general limit applies
        const success = await run({ type: 'join', ...selection,
          budget: toPrice(fields.get('budget')), consent: true, ...(clinic ? { clinic } : {}) }, 'Your agent is requesting quotes.');
        if (success) onJoined(selection);
      } finally { setSubmitting(false); }
    }}>
      <label>Location<select name="region" value={region} onChange={event => setRegion(event.target.value as typeof region)}>{regions.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Availability<select name="window" value={window} onChange={event => setWindow(event.target.value as typeof window)}>{windows.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Budget (USDC)<input required type="number" name="budget" min="0.01" max={MAX_PRICE} step="0.01" defaultValue={initialBudget} /></label>
      {already && <p role="status">You are already in this group. Close this window to see it, or choose another location or time.</p>}
      <button type="submit" className="button primary" disabled={busy || submitting || already}>{connect ? 'Connect and join' : 'Approve and join'}</button>
    </form>
  </Modal>;
}

function OfferRow({ offer, campaign, provider, canAct, showPrice, run, busy, account }: { offer: Offer; campaign: Campaign; canAct: boolean; showPrice?: boolean } & Pick<Props, 'provider' | 'run' | 'busy' | 'account'>) {
  const [dialog, setDialog] = useState<'publish' | 'approve' | 'confirm'>();
  const { step, start, working } = useWalletAction();
  const autopilot = Boolean(useAgentWallet(account)?.on);
  const open = offer.deadline > Date.now();
  const canReserve = !provider && !autopilot && Boolean(offer.chain) && campaign.mine?.status === 'Interested' && offer.price <= campaign.mine.budget;
  if (dialog === 'approve' && !canReserve && !working) setDialog(undefined); // the agent has the place now
  const amount = usdcText(toUsdc(offer.price));
  const times = deadlines(offer);
  const text = {
    publish: { title: 'Publish offer', button: 'Publish offer', done: 'Offer published. Members can join it now.',
      detail: `Put this group price on chain: ${money(offer.price)} each, at least ${offer.threshold} members. You cannot change it afterwards.` },
    approve: { title: 'Approve offer', button: 'Reserve and approve', done: 'Offer approved. Your money is reserved.',
      detail: `${offer.providerName} · ${money(offer.price)} · ${appointment(offer.appointmentAt)}` },
    confirm: { title: 'Confirm bookings', button: 'Close group and sign tickets', done: 'Bookings confirmed.',
      detail: `Confirm ${offer.queue.length} bookings at ${money(offer.price)} each. Your wallet closes the group and signs one ticket per member.` },
  };
  async function submit(kind: keyof typeof text) {
    const done = await start(report => navigator.locks.request(agentLock(account), { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('Your agent is working on this. Wait until it is done.');
      if (kind === 'approve' && await agentHolds(account, offer)) throw new Error('Your agent already holds this place. Press Resume, and it finishes the booking.');
      const { done: success } = text[kind];
      if (kind === 'publish') return run({ type: 'publish', offer: offer.id, consent: true, ...await publishOffer(offer) }, success);
      if (kind === 'approve') return run({ type: 'approve', offer: offer.id, consent: true, ...await reserve(offer, account, report) }, success);
      return run({ type: 'confirm', offer: offer.id, consent: true, tickets: await confirmGroup(offer, offer.providerName, report) }, success);
    }), text[kind].done);
    if (done) setDialog(undefined);
  }
  return <div className="offer-row">
    <div><b>{offer.providerName}</b><small>{!open ? 'Offer closed' : offer.chain ? `${offer.committed} of ${offer.threshold} reserved` : provider ? 'Not published yet' : 'Waiting for the lab to publish'}</small></div>
    {showPrice && <div><strong>{money(offer.price)}</strong></div>}
    {canAct && open && <div className="actions">
      {provider && !offer.chain && <button className="button primary" onClick={() => setDialog('publish')}>Publish offer</button>}
      {canReserve && <button className="button primary" onClick={() => setDialog('approve')}>Review</button>}
      {provider && offer.committed > 0 && offer.committed + offer.confirmed >= offer.threshold &&
        <button className="button primary" onClick={() => setDialog('confirm')}>Review bookings</button>}
    </div>}
    {dialog && <Modal title={text[dialog].title} description={text[dialog].detail} onClose={() => { if (!working) setDialog(undefined); }}>
      {dialog === 'approve' && <ul className="terms">
        <li>{amount} moves from your wallet into a smart contract and is held for your booking. This is a testnet demo price, not real money.</li>
        <li>You can withdraw until {dateTime(times.uncommitBy)}. The group closes by {dateTime(times.closesAt)}.</li>
        <li>If the group fails, or you do not pay by {dateTime(times.bookBy)}, you can take the money back.</li>
        <li>The lab sends your report encrypted, so only you can open it. Your wallet address, the lab, the amount and the time are public. Test names and results are not.</li>
      </ul>}
      <WalletStep step={step} />
      <button className="button primary" disabled={busy || working} onClick={() => void submit(dialog)}>{text[dialog].button}</button>
    </Modal>}
  </div>;
}

function CampaignCard({ campaign, data, run, busy, provider, account }: Props & { campaign: Campaign }) {
  const { step, start, working } = useWalletAction();
  const autopilot = Boolean(useAgentWallet(account)?.on);
  const reserved = campaign.mine?.status === 'Committed' ? campaign.mine.payment : undefined;
  const joined = campaign.offered.find(item => item.id === campaign.mine?.offer);
  const final = Boolean(reserved && joined && deadlines(joined).uncommitBy * 1000 < Date.now());
  const active = !!data.agent?.active;
  const open = campaign.closesAt > Date.now();
  const visibleOffers = campaign.offered.filter(item => item.deadline > Date.now() || item.id === campaign.mine?.offer);
  const allowed = active && (provider || Boolean(campaign.mine));
  return <article className="panel content-panel campaign-card">
    <div className="record-heading"><h2>{service.title}</h2></div>
    <p className="campaign-meta"><span><MapPin size={14} />{campaign.region}</span><span>{campaign.interested + campaign.committed + campaign.confirmed} in the pool</span></p>
    <CampaignFlow campaign={campaign} offers={visibleOffers} provider={provider} noLab={!provider && !hasLab(data, campaign)} review={visibleOffers.length > 0 && <div className="flow-offers">
      {visibleOffers.map(offer => <OfferRow key={offer.id} offer={offer} campaign={campaign} provider={provider} canAct={allowed} showPrice={visibleOffers.length > 1} run={run} busy={busy} account={account} />)}
    </div>} onCancel={!provider && campaign.mine && campaign.mine.status !== 'Confirmed' && open && !final ? () => void start(async () => {
      if (reserved) await unreserve(reserved);
      return run({ type: 'withdraw', campaign: campaign.id }, 'Deal cancelled.');
    }, 'Deal cancelled.') : undefined} cancelDisabled={busy || working} />
    {visibleOffers.map(offer => offer.talk && <AgentTalk key={offer.id} talk={offer.talk} lab={offer.providerName} />)}
    {!provider && <MemberSteps campaign={campaign} offers={visibleOffers} autopilot={autopilot} />}
    <WalletStep step={step} />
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
    <AgentWalletPanel data={props.data} provider={props.provider} account={props.account} />
    {!props.provider && <BalancePanel refresh={campaigns.map(item => `${item.id}:${item.mine?.status}`).join()} />}
    {props.provider && !props.data.policy && <Link className="button secondary" href="/provider/services">Set catalog rules <ChevronRight size={15} /></Link>}
    {campaigns.length > 1 && <div className="campaign-picker" role="group" aria-label="Choose a campaign">{campaigns.map(item =>
      <button key={item.id} type="button" className="button secondary" aria-pressed={campaign.id === item.id} onClick={() => setSelected(item.id)}>
        {item.region} · {item.window}
      </button>)}</div>}
    {campaign ? <CampaignCard key={campaign.id} campaign={campaign} {...props} /> : <div className="panel content-panel"><CampaignFlow /></div>}
    {join && <JoinCampaign account={props.account} run={props.run} busy={props.busy} joined={campaigns.filter(item => item.mine && item.closesAt > Date.now())} onClose={() => setJoin(false)} onJoined={selection => { setSelected(selection); setJoin(false); }} />}
  </>;
}

export function Catalog(props: Props) {
  const policy = props.data.policy ?? defaultPolicy;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const next = { standard: toPrice(fields.get('standard')), minimum: toPrice(fields.get('minimum')),
      threshold: Number(fields.get('threshold')), capacity: Number(fields.get('capacity')), region: fields.get('region') as Policy['region'], windows: fields.getAll('windows') as Policy['windows'] };
    await props.run({ type: 'policy', policy: next }, 'Catalog updated.');
  }
  return <>
    <SectionTitle title="Service catalog" />
    <AgentStatus {...props} />
    <section className="panel content-panel"><div className="rail-heading"><FlaskConical size={17} /><h2>{service.title}</h2></div>
      <form className="fields" onSubmit={save}>
        <div className="two-fields">{(['standard', 'minimum'] as const).map(field =>
          <label key={field}>{field === 'standard' ? 'List price (USDC)' : 'Minimum (USDC)'}<input name={field} type="number" required min="0.01" max={MAX_PRICE} step="any" defaultValue={policy[field] / PRICE_UNITS} /></label>)}</div>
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

function BookingCard({ booking, provider, run, busy, account, pass }: Props & { booking: Booking; pass?: Pass }) {
  const [dialog, setDialog] = useState<'ticket' | 'issue'>();
  const [chainStatus, setChainStatus] = useState<string>();
  // Once the chain has moved on, the talk between member and lab is over.
  const outcome = chainStatus === 'Disputed' ? 'The jurors decide now.' : chainStatus === 'Settled' ? 'Closed. The lab was paid.'
    : chainStatus === 'Refunded' ? 'Closed. The member was refunded.' : chainStatus === 'SplitSettlement' ? 'Closed. The payment was split.' : undefined;
  const unresolved = booking.issue && !booking.issue.resolvedAt && !outcome;
  return <article id={booking.id} className="panel content-panel network-booking">
    <div className="record-heading"><h2>{service.title}</h2><span className="badge">{chainStatus === 'Refunded' ? 'Closed' : booking.status}</span></div>
    <p>{booking.providerName} · {appointment(booking.appointmentAt)}</p>
    <div className="campaign-meta"><span>{money(booking.price)}</span><span><ShieldCheck size={14} />Both parties approved</span></div>
    <div className="actions">
      {!provider && booking.escrow && <button className="button secondary" onClick={() => setDialog('ticket')}><Ticket size={16} /> View pass</button>}
      {!provider && booking.escrow && !booking.issue && !outcome && booking.status !== 'Completed' && <button className="inline-link" onClick={() => setDialog('issue')}>Report issue <ChevronRight size={15} /></button>}
    </div>
    <EscrowPanel booking={booking} provider={provider} account={account} run={run} busy={busy} pass={pass} onStatus={setChainStatus} />
    {booking.issue && <div className="dispute-box">
      <b>{booking.issue.reason}</b><p>{booking.issue.resolvedAt ? 'Resolved' : outcome ?? booking.issue.response ?? 'Waiting for provider response'}</p>
      <small>{booking.issue.evidence}</small>
      {provider && unresolved && <form className="inline-form" onSubmit={event => {
        event.preventDefault();
        const response = new FormData(event.currentTarget).get('response') as Extract<NetworkCommand, { type: 'respond' }>['response'];
        void run({ type: 'respond', agreement: booking.id, response }, 'Response sent.');
      }}>
        <select name="response" aria-label="Provider response">{['Confirm terms', 'Offer a new appointment', 'Acknowledge the problem'].map(value => <option key={value}>{value}</option>)}</select>
        <button className="button secondary" disabled={busy}>Respond</button>
      </form>}
      {!provider && unresolved && booking.issue.response && <button className="button secondary" disabled={busy} onClick={() => void run({ type: 'resolve', agreement: booking.id }, 'Issue resolved.')}>Mark resolved</button>}
    </div>}
    {dialog === 'ticket' && <PassDialog booking={booking} account={account} when={appointment(booking.appointmentAt)} onClose={() => setDialog(undefined)} />}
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
  const [passes, setPasses] = useState<Record<string, Omit<Pass, 'again'> & { url: string }>>({});
  const notify = useUI(state => state.notify);
  const tickets = props.data.tickets;
  /** Checks the lab's own signature and the payment on chain. Nothing starts until the lab clicks. */
  const check = useCallback(async (id: string, url: string) => {
    setScan(false);
    const booking = tickets.find(item => item.id === id);
    if (!booking) return notify('This pass is not for this lab.', true);
    let problems: string[];
    try { problems = await checkScannedPass(url, booking); }
    catch (error) { problems = [walletError(error)]; }
    setPasses(previous => ({ ...previous, [id]: { ok: problems.length === 0, problems, url } }));
    if (problems.length) notify(problems[0], true);
  }, [notify, tickets]);

  const linked = Boolean(only && props.provider && tickets.some(item => item.id === only));
  useEffect(() => {
    if (linked && only && window.location.hash) void check(only, window.location.href);
    // Once per opened link. `check` changes with every store update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, only]);

  return <>
    <SectionTitle title={only ? 'Booking ticket' : issuesOnly ? 'Service issues' : fulfillment ? 'Fulfillment' : 'Bookings'}>
      {fulfillment && props.provider && <button className="button primary" type="button" onClick={() => setScan(true)}><ScanLine size={16} /> Scan pass</button>}
    </SectionTitle>
    {items.length ? <div className="two-col">{items.map(booking => {
      const pass = passes[booking.id];
      return <BookingCard key={booking.id} booking={booking} pass={pass && { ...pass, again: () => void check(booking.id, pass.url) }} {...props} />;
    })}</div> :
      <Empty title={only ? 'Pass not found' : issuesOnly ? 'No open issues' : 'No bookings yet'} detail={only ? 'This account has no booking for this pass. Check the link, or open it with the account of the lab that signed it.' : issuesOnly ? 'Reports appear here.' : fulfillment ? 'Scan a member’s pass to start a booking.' : 'Confirmed offers become bookings.'} />}
    {scan && <TicketScan onScan={check} onClose={() => setScan(false)} />}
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
      <CampaignFlow provider campaign={campaign} offers={campaign?.offered ?? []} />
      <p className="muted">{interested} in the interest pool{offer ? ` · ${money(offer.price)} quoted` : ''}</p>
    </section>
    <div className="two-col">
      <Link className="panel content-panel network-link" href="/provider/negotiations"><Activity size={19} /><span>Quote requests</span><b>{props.data.pending}</b><ArrowRight size={15} /></Link>
      <Link className="panel content-panel network-link" href="/provider/fulfillment"><BadgeCheck size={19} /><span>Bookings to fulfill</span><b>{props.data.tickets.filter(item => item.status === 'Booked').length}</b><ArrowRight size={15} /></Link>
      <Link className="panel content-panel network-link" href="/provider/fulfillment"><ScanLine size={19} /><span>Scan pass</span><ArrowRight size={15} /></Link>
    </div>
  </>;
}
