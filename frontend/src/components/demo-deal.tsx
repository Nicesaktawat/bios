'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation } from 'convex/react';
import { type NetworkView } from '@bios/backend/network';
import type { Snapshot } from '@bios/backend/model';
import { finishDemoRun, rememberDemoEmail, setDemoPlan, startDemoRun } from '@bios/backend/convex';
import { agentStore, approveSlot } from '@/lib/agent-wallet';
import { chainId } from '@/lib/wallet';
import { vault } from '@/lib/health';
import { agreementOf, pay, reserve, unreserve } from '@/lib/escrow';
import { canRunDemoDeal } from '@/lib/demo-accounts';
import { budgetOf, toPrice, useUI } from './ui';
import { PassDialog, useWalletAction, WalletStep } from './escrow-ui';
import type { RunNetwork } from './network';

type Campaign = NetworkView['campaigns'][number];
type Offer = Campaign['offered'][number];
type Booking = NetworkView['tickets'][number];
type Clinic = NetworkView['clinics'][number];

const appointment = (value: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' }).format(value) + ' · 08:00–12:00';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function liveClinic(network: NetworkView, clinicId?: string) {
  return (clinicId ? network.clinics.find(item => item.id === clinicId) : undefined)
    ?? network.clinics.find(item => /longivity/i.test(item.name));
}

function plannedCampaign(network: NetworkView, region?: string, window?: string) {
  return network.campaigns.find(item => item.closesAt > Date.now() && (!region || item.region === region) && (!window || item.window === window));
}

function liveOffer(campaign: Campaign | undefined, clinicId?: string) {
  if (!campaign) return undefined;
  const open = campaign.offered.filter(item => item.deadline > Date.now() || item.id === campaign.mine?.offer);
  return open.find(item => item.id === campaign.mine?.offer)
    ?? open.find(item => clinicId && item.provider === clinicId)
    ?? open.find(item => /longivity/i.test(item.providerName))
    ?? open[0];
}

function liveBooking(network: NetworkView) {
  return network.tickets.find(item => item.status !== 'Completed' && item.escrow);
}

function demoWindow(network: NetworkView, clinic: Clinic) {
  for (const window of clinic.windows) {
    const campaign = plannedCampaign(network, clinic.region, window);
    if (!campaign) return window;
    const offer = liveOffer(campaign, clinic.id);
    if (campaign.confirmed === 0 && !offer) return window;
    if (campaign.mine && campaign.mine.status !== 'Confirmed') return window;
  }
  return undefined;
}

async function waitFor(read: () => Snapshot | undefined, test: (snapshot: Snapshot) => boolean, ms: number, fail: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const snapshot = read();
    if (snapshot && test(snapshot)) return snapshot;
    await sleep(350);
  }
  throw new Error(fail);
}

export function DemoDeal({ email, data, run }: { email?: string; data: Snapshot; run: RunNetwork }) {
  const member = data.account.role === 'member';
  const allowed = member && canRunDemoDeal(email);
  const router = useRouter();
  const notify = useUI(state => state.notify);
  const { step, start, working } = useWalletAction();
  const startRun = useMutation(startDemoRun);
  const planRun = useMutation(setDemoPlan);
  const finishRun = useMutation(finishDemoRun);
  const saveEmail = useMutation(rememberDemoEmail);
  const latest = useRef(data);
  const followed = useRef('');
  const [status, setStatus] = useState('');
  const [pass, setPass] = useState<Booking>();
  latest.current = data;

  useEffect(() => {
    if (!pass) return;
    const booking = liveBooking(latest.current.network);
    if (booking) setPass(booking);
  }, [data, pass]);

  useEffect(() => {
    if (!allowed || !email) return;
    void saveEmail({ email }).catch(() => undefined);
  }, [allowed, email, saveEmail]);

  async function connectAgent() {
    if (latest.current.network.agent?.active) return;
    if (!await run({ type: 'connect' }, 'Agent connected.')) throw new Error('Connect the network agent first.');
  }

  async function leaveOpenDeals(keep?: Campaign) {
    for (const campaign of latest.current.network.campaigns) {
      if (!campaign.mine || campaign.mine.status === 'Confirmed' || campaign.id === keep?.id) continue;
      if (campaign.mine.payment) await start(() => unreserve(campaign.mine!.payment!), 'Reservation released.');
      await run({ type: 'withdraw', campaign: campaign.id }, 'Deal cancelled.');
    }
  }

  async function runMember(startedByMe: boolean) {
    const account = latest.current.account.id;
    setStatus('Starting the deal');
    router.push('/campaigns');
    await connectAgent();

    if (startedByMe) {
      setStatus('Waiting for Longivity Lab');
      const ready = await waitFor(
        () => latest.current,
        snapshot => Boolean(liveClinic(snapshot.network)),
        120000,
        'Longivity Lab catalog is not ready yet.',
      );
      const clinic = liveClinic(ready.network);
      if (!clinic) throw new Error('Longivity Lab is not ready yet.');
      if (!latest.current.demoRun?.window) {
        const window = demoWindow(ready.network, clinic);
        if (!window) throw new Error('Both campaign times already have a finished booking. Start a new group after those campaigns close.');
        await planRun({ region: clinic.region, window, clinic: clinic.id, ...(email ? { email } : {}) });
      }
    }

    setStatus('Waiting for the shared campaign');
    const planned = await waitFor(
      () => latest.current,
      snapshot => Boolean(snapshot.demoRun?.region && snapshot.demoRun.window && snapshot.demoRun.clinic && liveClinic(snapshot.network, snapshot.demoRun.clinic)),
      120000,
      'The demo campaign was not chosen.',
    );
    const clinic = liveClinic(planned.network, planned.demoRun?.clinic)!;
    const region = planned.demoRun!.region as Clinic['region'];
    const window = planned.demoRun!.window as Clinic['windows'][number];
    await leaveOpenDeals(plannedCampaign(planned.network, region, window));

    let campaign = plannedCampaign(latest.current.network, region, window);
    if (campaign?.mine?.status === 'Confirmed') {
      const booking = liveBooking(latest.current.network);
      if (booking) {
        if (!await agreementOf(booking)) {
          setStatus('Pay into escrow so the lab can scan the pass');
          if (!await start(() => pay(booking, account), 'Paid into escrow.')) throw new Error('The escrow payment did not finish.');
        }
        setStatus('');
        setPass(booking);
        return;
      }
    }
    if (!campaign?.mine) {
      const profile = await vault(account).questionnaires.get('profile');
      setStatus('Asking the agents to deal');
      await approveSlot(account, { region, window });
      const joined = await run({
        type: 'join', region, window, budget: toPrice(budgetOf(profile?.budget)), consent: true, clinic: clinic.id,
      }, 'Your agent is negotiating a group price.');
      if (!joined) throw new Error('The deal could not start.');
    }

    setStatus('Watching the agents deal');
    const priced = await waitFor(
      () => latest.current,
      snapshot => Boolean(liveOffer(plannedCampaign(snapshot.network, region, window), clinic.id)),
      180000,
      'The agents did not return a group price. Another member still needs to join.',
    );
    await sleep(4000);

    campaign = plannedCampaign(priced.network, region, window);
    let offer = liveOffer(campaign, clinic.id);
    if (!offer) throw new Error('The group price is missing.');
    if (campaign?.mine && offer.price > campaign.mine.budget) {
      throw new Error('This price is above the saved budget. Cancel and join again to change it.');
    }

    if (!offer.chain) {
      setStatus('Waiting for the lab to publish the price');
      const published = await waitFor(
        () => latest.current,
        snapshot => Boolean(liveOffer(plannedCampaign(snapshot.network, region, window), clinic.id)?.chain),
        180000,
        'The lab has not published the price yet.',
      );
      campaign = plannedCampaign(published.network, region, window);
      offer = liveOffer(campaign, clinic.id);
    }
    if (!campaign?.mine || !offer?.chain) throw new Error('The published offer is missing.');

    // With autopilot on, the agent reserves. Two reservations for one place would lock the money twice.
    if (campaign.mine.status === 'Interested' && !(await agentStore(account).get(chainId))?.on) {
      setStatus('Approve the wallet on this browser to reserve');
      const reserved = await start(async report => {
        const payment = await reserve(offer!, account, report);
        return run({ type: 'approve', offer: offer!.id, consent: true, ...payment }, 'Offer approved. Your money is reserved.');
      });
      if (!reserved) throw new Error('The reservation did not finish.');
    }

    setStatus('Waiting for the lab to sign the booking');
    const booked = await waitFor(
      () => latest.current,
      snapshot => Boolean(liveBooking(snapshot.network)),
      180000,
      'The lab has not signed the booking yet.',
    );
    const booking = liveBooking(booked.network);
    if (!booking) throw new Error('The booking pass is missing.');

    if (!await agreementOf(booking)) {
      setStatus('Approve the wallet on this browser to pay escrow');
      const paid = await start(() => pay(booking, account), 'Paid into escrow.');
      if (!paid) throw new Error('The escrow payment did not finish.');
    }

    setStatus('');
    setPass(booking);
    if (startedByMe) await finishRun({}).catch(() => undefined);
  }

  useEffect(() => {
    const demo = data.demoRun;
    if (!allowed || !demo || demo.status !== 'running') return;
    if (followed.current === demo.id) return;
    followed.current = demo.id;
    const startedByMe = demo.startedBy === data.account.id;
    void runMember(startedByMe).catch(error => {
      followed.current = '';
      setStatus('');
      notify(error instanceof Error ? error.message : 'The demo deal stopped.', true);
    });
  }, [allowed, data.account.id, data.demoRun?.id, data.demoRun?.status]);

  async function launch() {
    if (!allowed || working || status) return;
    try {
      await startRun({ ...(email ? { email } : {}) });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The demo deal could not start.', true);
    }
  }

  if (!allowed) return null;

  return <>
    <button type="button" className="demo-deal-launch" aria-label="Run demo deal" disabled={working || Boolean(status)} onClick={() => void launch()} />
    {(status || step) && <div className="demo-deal-status" role="status">{status}{step ? <> · <WalletStep step={step} /></> : null}</div>}
    {pass && member && <PassDialog booking={pass} account={data.account.id} when={appointment(pass.appointmentAt)} onClose={() => setPass(undefined)} />}
  </>;
}
