'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, Check, Download, FlaskConical, LockKeyhole, Plus, Send, Sparkles, Trash2, Upload } from 'lucide-react';
import type { Snapshot } from '@bios/backend/model';
import { clearPrivateData, exportPrivateData, importCsv, importSample, isCalendarDate, localAnswer, markerUnits, preferences, reading, vault, type Log, type Memory } from '@/lib/health';
import { seedVault } from '@/lib/seed-vault';
import { ageOn, biomeMarkerKeys, biomeMarkers } from '@/lib/biome-age';
import type { BookingPlan } from '@bios/backend/agent-plan';
import { DealProgress, PlanCard } from './chat-booking';
import type { RunNetwork } from './network';
import { Trends } from './overview';
import { budgetOf, formatDate, listPrice, MAX_PRICE, Modal, SectionTitle, useUI } from './ui';

async function localAction(action: () => Promise<unknown>, success: string) {
  try {
    await action();
    useUI.getState().notify(success);
  } catch (error) {
    useUI.getState().notify(error instanceof Error ? error.message : 'Could not update the health vault.', true);
  }
}

function today() { return new Date().toISOString().slice(0, 10); }

const profileFields = [
  ['goals', 'Health goals'], ['lastCheckup', 'Last checkup'], ['sleep', 'Sleep'], ['movement', 'Movement'],
  ['nutrition', 'Nutrition'], ['constraints', 'Constraints'], ['budget', 'Budget (USDC)'],
] as const;

function HealthProfile({ account }: { account: string }) {
  const db = vault(account);
  const profile = useLiveQuery(() => db.questionnaires.get('profile'), [db], null);
  return <details className="panel content-panel network-timeline">
    <summary>Private health profile</summary>
    {profile !== null && <form className="fields" key={JSON.stringify(profile)} onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const value = (key: string) => String(fields.get(key) ?? '').trim().slice(0, 200);
      void localAction(() => db.transaction('rw', db.questionnaires, async () => {
        const current = await db.questionnaires.get('profile');
        await db.questionnaires.put({
          ...current, id: 'profile', goals: value('goals'), lastCheckup: value('lastCheckup'), sleep: value('sleep'),
          movement: value('movement'), nutrition: value('nutrition'), constraints: value('constraints'), budget: value('budget'),
        });
      }), 'Profile saved on this device.');
    }}>
      <div className="two-fields">{profileFields.map(([key, label]) =>
        <label key={key}>{label}<input name={key} defaultValue={key === 'budget' && profile?.budget ? budgetOf(profile.budget) : profile?.[key]} maxLength={200} {...(key === 'budget'
          ? { type: 'number', min: 0.01, max: MAX_PRICE, step: '0.01' } : key === 'lastCheckup' ? { type: 'date' } : {})} /></label>)}</div>
      <button className="button secondary" type="submit">Save profile</button>
    </form>}
  </details>;
}

function BiomeAgeInputs({ account }: { account: string }) {
  const db = vault(account);
  const birthDate = useLiveQuery(async () => (await db.questionnaires.get('profile'))?.birthDate ?? '', [db]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const birthDate = String(fields.get('birthDate'));
    const date = String(fields.get('labDate'));
    void localAction(async () => {
      const hasLabs = biomeMarkerKeys.some(marker => fields.get(marker) !== '');
      if (!isCalendarDate(birthDate) || ageOn(birthDate, today()) < 20) throw new Error('Biome Age is available from age 20.');
      if (hasLabs && (!isCalendarDate(date) || date > today() || ageOn(birthDate, date) < 20)) throw new Error('Enter a valid lab date from age 20 onward.');
      if (hasLabs && biomeMarkerKeys.some(marker => fields.get(marker) === '')) throw new Error('Enter all nine values from the same lab date.');
      const id = `biome-age-${date}`;
      const labs = hasLabs ? biomeMarkerKeys.map(marker => ({
        ...reading(marker, String(fields.get(marker)), date, id), id: `${id}/${marker}`,
      })) : [];
      await db.transaction('rw', db.questionnaires, db.labReports, db.biomarkers, async () => {
        const profile = await db.questionnaires.get('profile');
        await db.questionnaires.put({
          id: 'profile', goals: '', lastCheckup: '', sleep: '', movement: '', nutrition: '', constraints: '', budget: '',
          ...profile, birthDate,
        });
        if (labs.length) {
          await db.labReports.put({ id, name: 'Biome Age lab panel', date, source: 'Manual' });
          await db.biomarkers.bulkPut(labs);
        }
      });
    }, 'Biome Age inputs saved on this device.');
  }

  return <section className="panel content-panel" id="biome-age-inputs">
    <h2>Biome Age inputs</h2>
    <p>Enter your birth date and nine blood results from one lab date, or upload the results as a CSV.</p>
    {birthDate !== undefined && <form className="fields" onSubmit={save}>
      <div className="two-fields">
        <label>Birth date<input name="birthDate" type="date" defaultValue={birthDate} max={today()} required /></label>
        <label>Lab date<input name="labDate" type="date" defaultValue={today()} max={today()} /></label>
      </div>
      <div className="biome-fields">{biomeMarkerKeys.map(marker => <label key={marker}>
        {biomeMarkers[marker]} ({markerUnits[marker]})<input name={marker} type="number" min="0.001" max={marker === 'Lymphocytes' || marker === 'RDW' ? 100 : 10000} step="any" />
      </label>)}</div>
      <button className="button secondary" type="submit">Save Biome Age inputs</button>
    </form>}
  </section>;
}

export function Health({ account, data }: { account: string; data?: Snapshot }) {
  const db = vault(account);
  const readings = useLiveQuery(() => db.biomarkers.orderBy('date').reverse().toArray(), [db]);
  const reports = useLiveQuery(() => db.labReports.orderBy('date').reverse().toArray(), [db]);
  const goals = useLiveQuery(() => db.healthGoals.toArray(), [db]);
  const logs = useLiveQuery(() => db.healthLogs.orderBy('date').reverse().toArray(), [db]);
  const [confirm, setConfirm] = useState(false);
  const [selected, setSelected] = useState('Glucose');
  const deal = data?.network.campaigns.find(item => item.closesAt > Date.now() && (item.mine?.status === 'Interested' || item.mine?.status === 'Committed'));
  const dealOffer = deal?.offered[0];

  useEffect(() => { void seedVault(account); }, [account]);
  useEffect(() => {
    const openHash = () => {
      const id = window.location.hash.slice(1);
      if (!id) return;
      const target = document.getElementById(id);
      const fold = target instanceof HTMLDetailsElement ? target : target?.closest('details');
      if (fold instanceof HTMLDetailsElement) fold.open = true;
      target?.scrollIntoView({ block: 'start' });
    };
    openHash();
    window.addEventListener('hashchange', openHash);
    return () => window.removeEventListener('hashchange', openHash);
  }, []);

  function addReading(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void localAction(async () => {
      await db.biomarkers.add(reading(selected, String(fields.get('value')), String(fields.get('date'))));
      form.reset();
    }, 'Reading saved on this device.');
  }
  function addGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const title = String(new FormData(form).get('goal')).trim();
    if (!title) return;
    void localAction(async () => { await db.healthGoals.add({ id: crypto.randomUUID(), title, done: false }); form.reset(); }, 'Goal saved.');
  }
  function addLog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const detail = String(fields.get('detail')).trim();
    if (!detail) return;
    void localAction(async () => {
      await db.healthLogs.add({ id: crypto.randomUUID(), kind: fields.get('kind') as Log['kind'], detail, date: today() });
      form.reset();
    }, 'Daily log saved.');
  }

  return <div className="health-vault">
    <SectionTitle title="Health Vault">
      {deal && <Link className={`agent-deal-icon ${dealOffer ? 'is-ready' : ''}`} href="/campaigns" aria-label={dealOffer ? 'Agent returned a group price' : 'Agent is still on the deal'}>
        <Sparkles size={18} />
      </Link>}
    </SectionTitle>
    <p className="health-vault-note"><LockKeyhole size={14} /> Records stay on this device.</p>
    <div className="health-vault-actions">
      <button className="button primary" onClick={() => void localAction(() => importSample(account), 'Synthetic baseline is in your Health Vault.')}><FlaskConical size={16} /> Import synthetic lab data</button>
      <label className="button secondary upload-button"><Upload size={16} /> Upload CSV<input aria-label="Upload lab CSV" type="file" accept=".csv,text/csv" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void localAction(() => importCsv(db, file), 'CSV report saved on this device.');
      }} /></label>
    </div>
    <div className="record-list health-report-list">
      {reports?.map(item => <div key={item.id}><span><b>{item.name}</b><small>{item.source} · {formatDate(item.date)}</small></span><LockKeyhole size={15} /></div>)}
      {reports?.length === 0 && <p className="muted">No lab reports imported.</p>}
      {!reports && <p className="muted">Opening local vault…</p>}
    </div>
    <Trends readings={readings ?? []} compact />
    <details className="panel content-panel health-fold" id="add-reading">
      <summary>Log a biomarker</summary>
      <form className="fields" onSubmit={addReading}>
        <label>Biomarker<select value={selected} onChange={event => setSelected(event.target.value)}>{Object.keys(markerUnits).map(item => <option key={item}>{item}</option>)}</select></label>
        <div className="two-fields"><label>Reading ({markerUnits[selected as keyof typeof markerUnits]})<input name="value" type="number" step="any" min="0.001" max="10000" required /></label>
        <label>Date<input name="date" type="date" defaultValue={today()} required /></label></div>
        <button className="button secondary" type="submit"><Plus size={16} /> Save reading</button>
      </form>
    </details>
    <details className="panel content-panel health-fold">
      <summary>Biome Age inputs</summary>
      <BiomeAgeInputs account={account} />
    </details>
    <details className="panel content-panel health-fold" id="goals">
      <summary>Goals and daily logs</summary>
      <form className="inline-form" onSubmit={addGoal}><input name="goal" aria-label="New goal" required maxLength={120} placeholder="Add a preventive-care goal" /><button className="button secondary" type="submit">Add goal</button></form>
      <div className="record-list">{goals?.map(item => <div key={item.id}><label className="check"><input type="checkbox" checked={item.done}
        onChange={event => { const done = event.target.checked; void localAction(() => db.healthGoals.update(item.id, { done }), 'Goal updated.'); }} />{item.title}</label></div>)}</div>
      <form className="fields" id="daily-logs" onSubmit={addLog}>
        <label>Category<select name="kind">{['Sleep', 'Movement', 'Nutrition', 'Habit'].map(item => <option key={item}>{item}</option>)}</select></label>
        <div className="inline-form"><input name="detail" aria-label="Log detail" required maxLength={180} placeholder="What would you like to log?" /><button className="button secondary" type="submit">Save log</button></div>
      </form>
      <div className="record-list scroll-list">{logs?.map(item => <div key={item.id}><span><b>{item.kind}</b><small>{item.detail}</small></span><small>{formatDate(item.date)}</small></div>)}</div>
    </details>
    <details className="panel content-panel health-fold">
      <summary>Private profile and data</summary>
      <HealthProfile account={account} />
      <p>Export all local records or clear this account’s vault. External agent summaries require separate approval for each request.</p>
      <div className="actions"><button className="button secondary" onClick={() => void localAction(() => exportPrivateData(db), 'Private export downloaded.')}><Download size={16} /> Export local data</button>
        <button className="button danger" onClick={() => setConfirm(true)}><Trash2 size={16} /> Delete local data</button></div>
    </details>
    {confirm && <Modal title="Delete local health data?" description="This permanently clears the current account’s biomarkers, reports, goals, logs, plans and agent history on this device." onClose={() => setConfirm(false)}>
      <button className="button danger" onClick={() => { setConfirm(false); void localAction(() => clearPrivateData(db), 'Local health data deleted.'); }}>Delete my local data</button>
    </Modal>}
  </div>;
}

export function PersonalAgent({ account, data, run, getToken }: { account: string; data: Snapshot; run: RunNetwork; getToken?: () => Promise<string | null> }) {
  const db = vault(account);
  const memories = useLiveQuery(() => db.personalAgentMemory.orderBy('at').toArray(), [db]);
  const readings = useLiveQuery(() => db.biomarkers.toArray(), [db], []);
  const plans = useLiveQuery(() => db.longevityPlans.orderBy('at').reverse().toArray(), [db], []);
  const history = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<'loading' | 'live' | 'local' | 'unavailable'>('loading');
  const [share, setShare] = useState(false);
  const [plan, setPlan] = useState<BookingPlan>();
  const [sending, setSending] = useState(false);
  const { marker, points } = preferences(draft, readings);
  const delta = points.length > 1 ? points.at(-1)!.value - points[0].value : null;
  const offerCount = data.network.campaigns.filter(item => item.mine?.status === 'Interested' && item.offered.length).length;
  const summary = {
    series: marker === 'LDL' ? 'Lipids' : marker,
    count: points.length,
    direction: delta === null ? 'unknown' : delta > 0 ? 'up' : delta < 0 ? 'down' : 'stable',
    consent: true as const,
  };

  useEffect(() => {
    const cancel = new AbortController();
    fetch('/api/bios/agent', { signal: cancel.signal }).then(async response => {
      if (!response.ok) throw new Error('Agent configuration unavailable.');
      const result = await response.json();
      setMode(result.external === true ? 'live' : 'local');
    }).catch(() => { if (!cancel.signal.aborted) setMode('unavailable'); });
    return () => cancel.abort();
  }, []);

  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [memories, sending, plan, data.network]);

  async function chat(message: string, source: 'local' | 'live' | 'summary') {
    const clean = message.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      let answer: string;
      if (source === 'local') {
        answer = localAnswer(clean, readings);
      } else {
        const token = await getToken?.();
        const response = await fetch('/api/bios/agent', {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ message: clean, ...(source === 'summary' ? { summary } : {}) }),
        });
        const result = await response.json();
        if (!response.ok || !result.answer) throw new Error(result.error || 'OpenAI is unavailable.');
        answer = result.answer;
        setPlan(result.plan);
      }
      const at = Date.now();
      const exchange: Memory[] = [
        { id: crypto.randomUUID(), role: 'user', message: clean, at },
        { id: crypto.randomUUID(), role: 'agent', message: answer, at: at + 1, source: source === 'local' ? 'local' : 'openai' },
      ];
      await db.personalAgentMemory.bulkAdd(exchange);
      if (source !== 'local' || (mode === 'local' && message === draft)) setDraft('');
    } catch (error) {
      useUI.getState().notify(error instanceof Error ? error.message : 'Agent is unavailable.', true);
    } finally {
      setSending(false);
      setShare(false);
    }
  }

  function savePlan() {
    void localAction(() => db.longevityPlans.add({
      id: crypto.randomUUID(), title: 'Metabolic follow-up',
      detail: 'Organize your readings, write down questions and discuss appropriate follow-up at a preventive-care visit.', at: Date.now(),
    }), 'Plan saved.');
  }

  return <>
    <SectionTitle title="Personal Agent" />
    <div className="agent-grid">
      <section className="panel chat">
        <div className="chat-head"><span className="rail-icon mint"><Sparkles size={18} /></span><div><h2>Chat</h2>
          <p>{mode === 'live' ? 'OpenAI' : mode === 'loading' ? 'Connecting…' : mode === 'unavailable' ? 'Connection unavailable' : 'On-device'}</p></div></div>
        <div className="chat-history" aria-live="polite" ref={history}>
          {memories?.length === 0 && <article className="message agent-message"><p>What would you like help with?</p></article>}
          {memories?.map(item => <article key={item.id} className={`message ${item.role}-message`}>
            <b>{item.role === 'user' ? 'You' : 'Personal Agent'}</b><p>{item.message}</p></article>)}
          <DealProgress data={data.network} account={account} />
          {plan && <PlanCard key={JSON.stringify(plan)} plan={plan} data={data.network} account={account} run={run} onClose={() => setPlan(undefined)} />}
          {sending && <p className="muted" role="status">Thinking…</p>}
        </div>
        <div className="chat-input">
          <form className="inline-form" onSubmit={event => {
            event.preventDefault();
            if (mode === 'live' || mode === 'local') void chat(draft, mode);
          }}>
            <input aria-label="Message Personal Agent" value={draft} onChange={event => setDraft(event.target.value)} maxLength={600} placeholder={`Try: book a checkup in Chiang Mai, up to ${listPrice(data.network.clinics)} USDC`} disabled={sending} />
            <button className="button primary" type="submit" disabled={sending || !draft.trim() || mode === 'loading' || mode === 'unavailable'} aria-label="Send message"><Send size={17} /></button>
          </form>
          {mode === 'live' && <div className="chat-sharing">
            <small>Only this message goes to OpenAI.</small>
            {points.length > 0 && <button className="inline-link" disabled={sending || !draft.trim()} onClick={() => setShare(true)}>Add vault summary</button>}
          </div>}
        </div>
      </section>
      <section className="panel content-panel agent-tools">
        <div className="rail-heading"><LockKeyhole size={17} /><h2>Health Vault</h2></div>
        <p>{readings.length} readings on this device</p>
        <Link className="inline-link" href="/health">Open Health Vault <ArrowRight size={15} /></Link>
        <button className="chip" disabled={sending} onClick={() => void chat('Review my glucose trend', 'local')}>Review my glucose trend</button>
        <details>
          <summary>Follow-up plan</summary>
          {plans.length > 0 && <div className="record-list">{plans.map(item => <div key={item.id}><span><b>{item.title}</b><small>{item.detail}</small></span><Check size={16} /></div>)}</div>}
          <button className="button secondary" onClick={savePlan}>Save follow-up plan</button>
        </details>
        <Link className="inline-link" href="/campaigns">{offerCount ? `${offerCount} offers to review` : 'Browse campaigns'} <ArrowRight size={15} /></Link>
      </section>
    </div>
    {share && <Modal title="Share vault summary?" description="OpenAI will receive this message and the summary below." onClose={() => setShare(false)}>
      <p>{draft}</p>
      <p>{summary.series} · {summary.count} readings · {summary.direction === 'unknown' ? 'No trend yet' : `Trend: ${summary.direction}`}</p>
      <button className="button primary" onClick={() => void chat(draft, 'summary')} disabled={sending}>Send with summary</button>
    </Modal>}
  </>;
}
