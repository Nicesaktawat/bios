'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import type { Address } from 'viem';
import { ExternalLink, Scale, Wallet } from 'lucide-react';
import { passQr } from '@plc/trust';
import { service, type NetworkCommand } from '@bios/backend/network';
import { act, agreementOf, balances, collectPayment, deliverReport, disputeReason, disputeWarning, openPass, openReport, pay, acceptDelivery, prepare, reclaim, simulatedCourt, startService, usdcText, withdrawAll, type Agreement, type Booking } from '@/lib/escrow';
import { importLabReport, vault } from '@/lib/health';
import { connect, walletError } from '@/lib/wallet';
import { Modal, useUI } from './ui';

type Run = (command: NetworkCommand, success?: string) => Promise<boolean>;
type Step = (text: string) => void;
const POLL = 5000;
export const dateTime = (unix: number | bigint) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' }).format(Number(unix) * 1000);

/** Runs one wallet action at a time, says which step the wallet is asking about, and explains failures. */
export function useWalletAction() {
  const [step, setStep] = useState('');
  const notify = useUI(state => state.notify);
  const start = useCallback(async (action: (step: Step) => Promise<unknown>, success?: string) => {
    setStep('Check your wallet');
    try {
      const result = await action(setStep);
      if (result === false) return false; // the store already explained why
      if (success) notify(success);
      return true;
    } catch (error) {
      notify(walletError(error), true);
      return false;
    } finally { setStep(''); }
  }, [notify]);
  return { step, start, working: step !== '' };
}

export function WalletStep({ step }: { step: string }) {
  return step ? <p className="muted" role="status"><Wallet size={14} aria-hidden="true" /> {step}</p> : null;
}

/** `undefined` while loading, `null` when nothing is in escrow yet. */
export function useAgreement(booking: Booking) {
  const [agreement, setAgreement] = useState<Agreement | null>();
  const [offline, setOffline] = useState(false);
  const refresh = useCallback(async () => {
    if (!booking.escrow) return;
    try { setAgreement(await agreementOf(booking)); setOffline(false); }
    catch { setOffline(true); }
    // The agreement id is all this needs. A new booking object arrives with every store update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.escrow?.agreementId]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL);
    return () => clearInterval(timer);
  }, [refresh]);
  return { agreement, offline, refresh };
}

const statusText: Record<Agreement['status'], string> = {
  None: 'Awaiting payment', Funded: 'Paid into escrow', InProgress: 'Service started', EvidenceSubmitted: 'Delivered, in review',
  Disputed: 'In dispute', Settled: 'Lab paid', Refunded: 'Refunded', SplitSettlement: 'Split between both sides',
};

/** The lab's check of one scanned pass. `again` repeats it, for example after the member pays. */
export type Pass = { ok: boolean; problems: string[]; again: () => void };
type PanelProps = { booking: Booking; provider: boolean; account: string; run: Run; busy: boolean; pass?: Pass; onStatus?: (status?: Agreement['status']) => void };

/** Payment status and every action that moves money for one booking. */
export function EscrowPanel({ booking, provider, account, run, busy, pass, onStatus }: PanelProps) {
  const { agreement, offline, refresh } = useAgreement(booking);
  const chainStatus = agreement?.status;
  const latest = useRef({ pass, onStatus });
  useEffect(() => { latest.current = { pass, onStatus }; });
  useEffect(() => {
    latest.current.onStatus?.(chainStatus);
    if (chainStatus === 'Funded' && latest.current.pass?.ok === false) latest.current.pass.again();
  }, [chainStatus]);
  const { step, start, working } = useWalletAction();
  const [dialog, setDialog] = useState<'deliver' | 'dispute'>();
  const [report, setReport] = useState<{ missing: string[]; ordered: number; delivered: number }>();
  const [doubt, setDoubt] = useState('');
  const unresolved = booking.issue && !booking.issue.resolvedAt;
  const disabled = busy || working;
  if (!booking.escrow) return <p className="muted">Made before escrow payments. No money moves through BIOS.</p>;

  const go = async (action: (step: Step) => Promise<unknown>, success: string) => {
    const done = await start(action, success);
    await refresh();
    return done;
  };
  const can = (name: Agreement['actions'][number]) => !provider && Boolean(agreement?.actions.includes(name));
  const reviewOver = agreement?.status === 'EvidenceSubmitted' && Number(agreement.reviewEndsAt) * 1000 < Date.now();
  const settled = agreement?.status === 'Settled';
  const noReport = agreement?.status === 'EvidenceSubmitted' && !booking.result;
  const courtName = simulatedCourt ? 'simulated court' : 'Kleros';

  return <div className="escrow-panel">
    <p role="status" aria-label="Escrow status"><span className="badge">{agreement === undefined ? 'Reading the chain…' : noReport ? 'Waiting for the report' : statusText[agreement?.status ?? 'None']}</span>
      {offline && <small className="muted"> Cannot reach the chain. Retrying.</small>}</p>
    {agreement?.status === 'EvidenceSubmitted' && <small className="muted">Review ends {dateTime(agreement.reviewEndsAt)}. After that the lab can collect the payment.</small>}
    {noReport && !provider && <small className="muted">The lab recorded the delivery on chain, but its report has not arrived here. If it does not come, report an issue and open a dispute before the review ends.</small>}
    {agreement?.status === 'Funded' && !provider && <small className="muted">The lab must deliver by {dateTime(agreement.deliverBy)}, or you can claim a full refund.</small>}
    {pass && (!pass.ok || agreement?.status === 'Funded') && <p role="status">{pass.ok ? 'Valid pass. The payment is in escrow.' : pass.problems.join('. ')}</p>}
    <WalletStep step={step} />
    <div className="actions">
      {!provider && agreement === null && <button className="button primary" disabled={disabled}
        onClick={() => void go(() => pay(booking, account), 'Paid into escrow.')}>Pay into escrow</button>}
      {can('cancel') && <button className="button secondary" disabled={disabled}
        onClick={() => void go(() => act(booking, { action: 'cancel' }), 'Cancelled. The full price is back in your balance.')}>Cancel and refund</button>}
      {can('refund') && <button className="button primary" disabled={disabled}
        onClick={() => void go(() => act(booking, { action: 'refund' }), 'The full price is back in your balance.')}>Claim refund</button>}
      {!provider && booking.result && <button className="button secondary" disabled={disabled} onClick={() => void start(async () => {
        const checked = await openReport(booking, account);
        await importLabReport(vault(account), booking.id, checked.report);
        setReport(checked);
      }, 'Report matches the chain. Saved to Health Vault.')}>Check and save report</button>}
      {!provider && booking.status === 'Delivered' && !unresolved && (can('accept') || settled) && <button className="button primary" disabled={disabled}
        onClick={() => void go(async () => {
          if (!settled && !doubt) {
            const checked = await openReport(booking, account).catch(() => undefined);
            if (checked) setReport(checked);
            if (!checked || checked.missing.length) {
              setDoubt(checked ? `Missing: ${checked.missing.join(', ')}.` : 'This browser could not check the report.');
              return false;
            }
          }
          await acceptDelivery(booking);
          setDoubt('');
          return run({ type: 'complete', agreement: booking.id }, 'Delivery confirmed. The lab is paid.');
        }, 'Delivery confirmed. The lab is paid.')}>{doubt && !settled ? 'Pay the lab anyway' : 'Confirm delivery'}</button>}
      {can('dispute') && booking.issue && <button className="button secondary" disabled={disabled} onClick={() => setDialog('dispute')}><Scale size={16} /> Open {courtName} dispute</button>}

      {provider && agreement?.status === 'Funded' && pass?.ok && <button className="button primary" disabled={disabled}
        onClick={() => void go(() => startService(booking), 'Service started.')}>Start service</button>}
      {provider && booking.status === 'Booked' && (agreement?.status === 'InProgress' || agreement?.status === 'EvidenceSubmitted') &&
        <button className="button primary" disabled={disabled} onClick={() => setDialog('deliver')}>Send report</button>}
      {provider && reviewOver && <button className="button primary" disabled={disabled}
        onClick={() => void go(() => collectPayment(booking), 'Payment collected.')}>Collect payment</button>}
      {agreement?.dispute?.url && <a className="button secondary" href={agreement.dispute.url} target="_blank" rel="noreferrer">Kleros case {`${agreement.dispute.id}`} <ExternalLink size={14} /></a>}
    </div>
    {provider && agreement?.status === 'Funded' && !pass && <small className="muted">Scan the member’s pass to start.</small>}
    {agreement?.dispute && simulatedCourt && <small className="muted">Simulated dispute on a local chain. This is not a real Kleros case.</small>}
    {report && <p role="status">{report.missing.length
      ? `${report.delivered} of ${report.ordered} tests delivered. Missing: ${report.missing.join(', ')}.`
      : `All ${report.ordered} tests delivered.`}</p>}
    {doubt && can('accept') && !unresolved && <p role="alert">{doubt} Paying releases the full price to the lab, and you cannot open a dispute afterwards. To object, report an issue instead.</p>}
    {dialog === 'deliver' && <DeliverDialog booking={booking} account={account} run={run} onClose={() => { setDialog(undefined); void refresh(); }} />}
    {dialog === 'dispute' && <DisputeDialog booking={booking} account={account} deadline={agreement!.reviewEndsAt} courtName={courtName} onClose={() => { setDialog(undefined); void refresh(); }} />}
  </div>;
}

function DeliverDialog({ booking, account, run, onClose }: Pick<PanelProps, 'booking' | 'account' | 'run'> & { onClose: () => void }) {
  const { step, start, working } = useWalletAction();
  const [leaveOut, setLeaveOut] = useState('');
  return <Modal title="Send report" description="The report is synthetic. It is encrypted here, and only the member can open it. The chain gets a sealed fingerprint, not the results." onClose={() => { if (!working) onClose(); }}>
    <label>Tests in this report<select value={leaveOut} disabled={working} onChange={event => setLeaveOut(event.target.value)}>
      <option value="">All {service.items.length} tests</option>
      {service.items.map(item => <option key={item} value={item}>Demo: leave out {item}</option>)}
    </select></label>
    <WalletStep step={step} />
    <button className="button primary" disabled={working} onClick={async () => {
      const done = await start(async () => {
        const report = await deliverReport(booking, account, service.items.find(item => item === leaveOut));
        return run({ type: 'deliver', agreement: booking.id, report }, 'Report sent to the member.');
      }, 'Report sent to the member.');
      if (done) onClose();
    }}>Sign and send</button>
  </Modal>;
}

function DisputeDialog({ booking, account, deadline, courtName, onClose }: Pick<PanelProps, 'booking' | 'account'> & { deadline: bigint; courtName: string; onClose: () => void }) {
  const { step, start, working } = useWalletAction();
  const [ready, setReady] = useState<{ request: Parameters<typeof act>[1]; text: string; summary: string; warning?: string }>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let active = true;
    void (async () => {
      const report = await openReport(booking, account).catch(() => undefined);
      const request = { action: 'dispute', reason: disputeReason[booking.issue!.reason] ?? 'incomplete',
        ...(report ? { tests: { ordered: report.ordered, delivered: report.delivered } } : {}) } as const;
      const { publicEvidence, transaction } = await prepare(booking, request);
      if (active) setReady({ request, text: publicEvidence!.description, summary: transaction.summary, warning: disputeWarning(request.reason, report) });
    })().catch(error => { if (active) setFailure(walletError(error)); });
    return () => { active = false; };
    // Prepared once, for exactly what the member reviews here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <Modal title={`Open ${courtName} dispute`} description={`Jurors decide who gets the escrowed payment. Open it before ${dateTime(deadline)}.`} onClose={() => { if (!working) onClose(); }}>
    {failure ? <p role="alert">{failure}</p> : ready ? <>
      {ready.warning && <p role="alert"><b>{ready.warning}</b></p>}
      <p>{ready.summary}.</p>
      <p><b>Everyone will be able to read this, forever:</b></p>
      <pre className="public-evidence">{ready.text}</pre>
    </> : <p role="status">Preparing…</p>}
    <WalletStep step={step} />
    <button className="button primary" disabled={!ready || working} onClick={async () => {
      if (await start(() => act(booking, ready!.request), 'Dispute opened.')) onClose();
    }}>Open dispute</button>
  </Modal>;
}

/** The lab-signed Booking Pass. The QR carries the whole ticket, so the lab checks it without trusting BIOS. */
export function PassDialog({ booking, account, when, onClose }: { booking: Booking; account: string; when: string; onClose: () => void }) {
  const [pass, setPass] = useState<{ qr: string; url: string; items: string[] }>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let active = true;
    void openPass(booking, account)
      .then(async ({ url, ticket }) => ({ url, qr: await passQr(url), items: ticket.details.items }))
      .then(value => { if (active) setPass(value); })
      .catch(error => { if (active) setFailure(walletError(error)); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.id, account]);
  return <Modal title="Booking pass" description={`${booking.providerName} · ${when}`} onClose={onClose}>
    <div className="booking-ticket">
      {pass && <Image src={pass.qr} unoptimized width={300} height={300} alt="QR code to show at the lab" />}
      {failure ? <p role="alert">{failure}</p> : <span className="badge">{pass ? 'Signed by the lab' : 'Opening pass…'}</span>}
      {pass && <p>{pass.items.join(', ')}</p>}
      <p>Show this only to the lab. It works after you pay into escrow.</p>
      <p>{booking.cancellation}</p>
      {pass && <a className="inline-link" href={pass.url}>Pass link</a>}
    </div>
  </Modal>;
}

/** `refresh` is any text that changes when the member's money may have moved. */
export function BalancePanel({ refresh }: { refresh: string }) {
  const { step, start, working } = useWalletAction();
  const [wallet, setWallet] = useState<Address>();
  const [amounts, setAmounts] = useState<Awaited<ReturnType<typeof balances>>>();
  const load = async (address: Address) => { setAmounts(await balances(address)); setWallet(address); };
  const after = (action: () => Promise<unknown>, success: string) => void start(async () => { await action(); await load(wallet!); }, success);
  useEffect(() => {
    let active = true;
    if (wallet) void balances(wallet).then(value => { if (active) setAmounts(value); }).catch(() => undefined); // The Refresh button still works.
    return () => { active = false; };
  }, [refresh, wallet]);
  return <section className="panel network-agent" aria-label="Your balance">
    <span className="rail-icon"><Wallet size={17} /></span>
    <div><b>Your balance</b>{amounts ? <>
      <small>{usdcText(amounts.wallet)} in your wallet</small>
      {amounts.reserved > 0n && <small>{usdcText(amounts.reserved)} held for your booking</small>}
      {amounts.available > 0n && <small>{usdcText(amounts.available)} ready to withdraw</small>}
    </> : <small>Test money, kept separate from other members</small>}<WalletStep step={step} /></div>
    <div className="actions">
      <button className="button secondary" disabled={working} onClick={() => void start(async () => load((await connect()).account.address))}>{amounts ? 'Refresh' : 'Show balance'}</button>
      {amounts && amounts.reserved > 0n && <button className="button secondary" disabled={working} onClick={() => after(reclaim, 'Checked your reservations.')}>Reclaim unused</button>}
      {amounts && amounts.available > 0n && <button className="button secondary" disabled={working} onClick={() => after(withdrawAll, 'Sent to your wallet.')}>Withdraw</button>}
    </div>
  </section>;
}
