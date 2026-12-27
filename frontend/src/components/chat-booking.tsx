'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useLiveQuery } from 'dexie-react-hooks';
import { regions, service, windows, type NetworkView } from '@bios/backend/network';
import type { BookingPlan } from '@bios/backend/agent-plan';
import { agentStore, approveSlot, fundAgent } from '@/lib/agent-wallet';
import { balances, bookingProgress, toUsdc } from '@/lib/escrow';
import { vault } from '@/lib/health';
import { chainId } from '@/lib/wallet';
import { AgentTalk, useAgentStatus } from './agent-ui';
import { PassDialog, useAgreement, useWalletAction, WalletStep } from './escrow-ui';
import type { RunNetwork } from './network';
import { budgetOf, hasLab, listPrice, MAX_PRICE, money, toPrice } from './ui';

type Campaign = NetworkView['campaigns'][number];
type Booking = NetworkView['tickets'][number];
const when = (value: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' }).format(value) + ' · 08:00–12:00';

/** What the agent understood. The member can correct it, and one approval covers the money, the booking and the payment. */
export function PlanCard({ plan, data, account, run, onClose }: { plan: BookingPlan; data: NetworkView; account: string; run: RunNetwork; onClose: () => void }) {
  const profile = useLiveQuery(async () => await vault(account).questionnaires.get('profile') ?? {}, [account]) as { budget?: string } | undefined;
  const { step, start, working } = useWalletAction();
  const [region, setRegion] = useState(plan.region ?? regions[0]);
  const [window, setWindow] = useState(plan.window ?? windows[0]);
  const joined = data.campaigns.some(item => item.mine && item.closesAt > Date.now() && item.region === region && item.window === window);
  if (!profile) return null;

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const budget = toPrice(new FormData(event.currentTarget).get('budget'));
    void start(async report => {
      if (!data.agent?.active && !await run({ type: 'connect' }, 'Agent connected.')) return false;
      const wallet = await agentStore(account).get(chainId);
      const held = wallet ? await balances(wallet.address) : undefined;
      const left = held ? held.wallet + held.available : 0n;
      const missing = toUsdc(budget) > left ? toUsdc(budget) - left : 0n;
      if (!wallet?.on || missing) await fundAgent(account, false, missing, wallet?.limit ?? budget, report);
      await approveSlot(account, { region, window }, budget); // for this request only
      if (!await run({ type: 'join', region, window, budget, consent: true }, 'Your agent is on it.')) return false;
      onClose();
    });
  }
  return <article className="message agent-message plan-card" aria-label="Booking plan"><b>Personal Agent</b>
    <form className="fields" onSubmit={approve}>
      <p>{service.title}: {service.items.join(', ')}</p>
      <div className="two-fields">
        <label>Location<select value={region} onChange={event => setRegion(event.target.value as typeof region)}>{regions.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Availability<select value={window} onChange={event => setWindow(event.target.value as typeof window)}>{windows.map(value => <option key={value}>{value}</option>)}</select></label>
      </div>
      <label>Most I may pay (USDC)<input name="budget" type="number" required min="0.01" max={MAX_PRICE} step="0.01" defaultValue={plan.budgetUsdc ?? budgetOf(profile.budget, listPrice(data.clinics))} /></label>
      <small className="muted">After you approve, I join a group, let the agents bargain, reserve the place and pay into escrow without asking again. The lab gets the money only after its report. Test money only.</small>
      {joined && <p role="status">You already have a request for this place and time. Its progress is below.</p>}
      {!joined && !hasLab(data, { region, window }) && <p role="status">No lab serves this place and time yet. Choose another one.</p>}
      <WalletStep step={step} />
      <div className="actions"><button className="button primary" disabled={working || joined || !hasLab(data, { region, window })}>Approve, handle it for me</button>
        <button type="button" className="button secondary" disabled={working} onClick={onClose}>Not now</button></div>
    </form>
  </article>;
}

function BookingLine({ booking, account }: { booking: Booking; account: string }) {
  const { agreement } = useAgreement(booking);
  const [open, setOpen] = useState(false);
  if (agreement === undefined) return null;
  const status = agreement?.status ?? 'None';
  return <>
    <p>{bookingProgress(status, money(booking.price), booking.providerName, when(booking.appointmentAt), Boolean(booking.result))}</p>
    {status === 'EvidenceSubmitted' && booking.status === 'Delivered' && <p><Link className="inline-link" href="/agreements">Check it, then confirm delivery or report an issue</Link></p>}
    {status === 'Disputed' && <p><Link className="inline-link" href="/disputes">See the case</Link></p>}
    {status === 'Funded' && <button type="button" className="button primary" onClick={() => setOpen(true)}>Show my QR pass</button>}
    {open && <PassDialog booking={booking} account={account} when={when(booking.appointmentAt)} onClose={() => setOpen(false)} />}
  </>;
}

/** Live progress of the member's current request. It is read from the network and the chain, so the model cannot make it up. */
export function DealProgress({ data, account }: { data: NetworkView; account: string }) {
  const { now, issue } = useAgentStatus();
  const bookingOf = (campaign: Campaign) => data.tickets.find(item => item.campaign === campaign.id);
  const campaign = data.campaigns.find(item => item.mine && (item.mine.status === 'Confirmed' ? bookingOf(item)?.status !== 'Completed' : item.closesAt > Date.now()))
    ?? data.campaigns.find(item => item.mine?.status === 'Confirmed' && item.closesAt > Date.now()); // otherwise the last finished one, so the chat shows how it ended
  if (!campaign?.mine) return null;
  const { mine } = campaign;
  const booking = bookingOf(campaign);
  const offer = campaign.offered.find(item => item.id === mine.offer) ?? campaign.offered.find(item => item.deadline > Date.now());
  const missing = offer ? offer.threshold - offer.committed - offer.confirmed : 0;
  return <article className="message agent-message deal-progress" aria-label="Request progress"><b>Personal Agent</b>
    <p>You are in the {campaign.region} group, {campaign.window.toLowerCase()}, up to {money(mine.budget)}. {campaign.interested + campaign.committed + campaign.confirmed} in the group.</p>
    {!offer && <p>{campaign.dealing ? 'The two agents are bargaining now…' : hasLab(data, campaign) ? 'Waiting for more members or a lab that can offer a group price.' : 'No lab serves this place and time yet. Cancel it in Campaigns and choose another one.'}</p>}
    {offer && <p>The agents agreed on {money(offer.price)}. The list price is {money(offer.standard)}.</p>}
    {offer?.talk && <details><summary>See how they bargained</summary><AgentTalk talk={offer.talk} lab={offer.providerName} /></details>}
    {offer && mine.status === 'Interested' && <p>{offer.price > mine.budget ? 'This is above your limit, so nothing was reserved.' : offer.chain ? 'Reserving your place is next.' : `Waiting for ${offer.providerName} to publish the price.`}</p>}
    {mine.status === 'Committed' && <p>Your place is reserved. {missing > 0 ? `Waiting for ${missing} more.` : 'Waiting for the lab to sign.'}</p>}
    {booking?.escrow && <BookingLine booking={booking} account={account} />}
    {(issue || now) && <p className="muted" role="status">{issue || `${now}…`}</p>}
  </article>;
}
