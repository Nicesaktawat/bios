'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { create } from 'zustand';
import { useLiveQuery } from 'dexie-react-hooks';
import { Bot } from 'lucide-react';
import { parseUnits } from 'viem';
import type { NetworkCommand, NetworkView, Talk } from '@bios/backend/network';
import { agentLock, agentStore, emptyAgent, fundAgent, nextTask, perform, retryDelay, waitingFor } from '@/lib/agent-wallet';
import { balances, usdcText } from '@/lib/escrow';
import { chainId, setAgentKey, walletError } from '@/lib/wallet';
import { useWalletAction, WalletStep } from './escrow-ui';
import { listPrice, MAX_PRICE, money, PRICE_UNITS, toPrice, useUI } from './ui';

type Props = { data: NetworkView; provider: boolean; account: string; run: (command: NetworkCommand, success?: string) => Promise<boolean> };
const RETRY = 15000;
export const useAgentStatus = create<{ now: string; issue: string }>(() => ({ now: '', issue: '' }));
export const useAgentWallet = (account: string) => useLiveQuery(() => agentStore(account).get(chainId), [account]);

/** Works on every page while BIOS is open: one task at a time, and only in one tab. */
export function AgentRunner({ data, provider, account, run }: Props) {
  const wallet = useAgentWallet(account);
  const [tick, setTick] = useState(0);
  const working = useRef(false);
  const paid = useRef(new Set<string>());
  const failures = useRef(0);
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  useEffect(() => {
    setAgentKey(wallet?.key);
    return () => setAgentKey(undefined);
  }, [wallet?.key]);

  useEffect(() => {
    if (!wallet?.on || working.current) return;
    const task = nextTask(data, provider, wallet, paid.current, Date.now());
    if (!task) return;
    const again = (delay: number) => setTimeout(() => { working.current = false; setTick(value => value + 1); }, delay);
    working.current = true;
    void navigator.locks.request(agentLock(account), { ifAvailable: true }, async lock => {
      if (!lock) return again(RETRY); // another tab is doing it
      useAgentStatus.setState({ now: task.text, issue: '' });
      try {
        const command = await perform(task, wallet, account, () => undefined);
        if (command && !await latest.current(command, `Your agent: ${task.text.toLowerCase()} is done.`)) throw new Error('BIOS did not accept this step.');
        if (task.kind === 'pay') paid.current.add(task.booking.id);
        failures.current = 0;
        again(1500);
      } catch (error) {
        const delay = retryDelay(++failures.current);
        useAgentStatus.setState({ issue: `${walletError(error)} Trying again in ${delay / 1000} seconds.` });
        again(delay);
      } finally { useAgentStatus.setState({ now: '' }); }
    });
  }, [data, provider, account, wallet, tick]);
  return null;
}

export function AgentWalletPanel({ data, provider, account }: Omit<Props, 'run'>) {
  const wallet = useAgentWallet(account);
  const { now, issue } = useAgentStatus();
  const { step, start, working } = useWalletAction();
  const notify = useUI(state => state.notify);
  const [adding, setAdding] = useState(false);
  const [left, setLeft] = useState<Awaited<ReturnType<typeof balances>>>();
  const refresh = `${wallet?.address}/${wallet?.on}/${now}/${working}`;
  useEffect(() => {
    let active = true;
    if (wallet) void balances(wallet.address).then(value => { if (active) setLeft(value); }).catch(() => undefined);
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  function fund(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void start(async report => {
      await fundAgent(account, provider, provider ? 0n : parseUnits(String(fields.get('amount')), 6), provider ? 0 : toPrice(fields.get('limit')), report);
      setAdding(false);
    }, 'Your agent is working.');
  }
  const status = issue || (now ? `${now}…` : wallet ? waitingFor(data, provider, wallet, left && left.wallet + left.available, Date.now()) : provider
    ? 'Let your agent publish the agreed price and sign the bookings.' : 'Let your agent reserve and pay for you. It can only spend what you give it.');
  return <section className="panel content-panel" aria-label="Agent wallet">
    <div className="network-agent agent-wallet">
      <span className="rail-icon"><Bot size={17} /></span>
      <div><b>Agent autopilot</b><small role="status">{status}</small>
        {wallet && left && !provider && <small>{usdcText(left.wallet + left.available)} left to spend · at most {money(wallet.limit)} per booking, or what you approve in the chat</small>}
        <WalletStep step={step} /></div>
      <div className="actions">
        {!wallet?.on && !adding && <button className="button primary" disabled={working || !data.agent?.active} onClick={() => setAdding(true)}>Set up agent</button>}
        {wallet?.on && <button className="button secondary" onClick={() => void agentStore(account).update(chainId, { on: false })}>Pause</button>}
        {wallet && !wallet.on && !adding && <button className="button secondary" disabled={working} onClick={() => void agentStore(account).update(chainId, { on: true })}>Resume</button>}
        {wallet && <button className="button secondary" disabled={working || Boolean(now)} onClick={() => void start(async () => { const done = await emptyAgent(account, provider ? [] : data.tickets); if (done) notify(done); })}>Take money back</button>}
      </div>
    </div>
    {adding && <form className="fields" onSubmit={fund}>
      {!provider && <div className="two-fields">
        <label>Give the agent (USDC)<input name="amount" type="number" required min="0.01" max="1000" step="0.01" defaultValue={listPrice(data.clinics)} /></label>
        <label>Most per booking (USDC)<input name="limit" type="number" required min="0.01" max={MAX_PRICE} step="0.01" defaultValue={wallet?.limit ? wallet.limit / PRICE_UNITS : listPrice(data.clinics)} /></label>
      </div>}
      <p className="muted">{provider ? 'Your wallet sends a little test ETH for fees.' : 'Your wallet sends this test USDC and a little test ETH for fees.'} The agent then acts without asking. Its key stays in this browser, so use test money only.</p>
      <div className="actions"><button className="button primary" disabled={working}>Fund and switch on</button>
        <button type="button" className="button secondary" disabled={working} onClick={() => setAdding(false)}>Not now</button></div>
    </form>}
  </section>;
}

export function AgentTalk({ talk, lab }: { talk: Talk[]; lab: string }) {
  return <section className="agent-talk" aria-label="How the agents agreed">
    <h3>How the agents agreed</h3>
    <ol>{talk.map((line, index) => <li key={index} data-role={line.role} style={{ animationDelay: `${index * 0.35}s` }}>
      <small>{line.role === 'provider' ? `${lab} agent · sells for the lab` : 'Group agent · buys for the members'}</small>
      <p>{line.text}</p><b>{money(line.price)}</b>
    </li>)}</ol>
  </section>;
}
