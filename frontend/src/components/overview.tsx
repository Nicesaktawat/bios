'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, CalendarDays, Check, ChevronLeft, ChevronRight, Footprints, LockKeyhole, Moon, Plus, Sparkles, Target, TrendingUp } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useLiveQuery } from 'dexie-react-hooks';
import type { Snapshot } from '@bios/backend/model';
import { defaultPolicy, service, type ClinicListing } from '@bios/backend/network';
import { markerUnits, vault, type Log, type Marker, type Reading } from '@/lib/health';
import { biomeAge } from '@/lib/biome-age';
import { formatDate, Modal, money } from './ui';
import { activeMemberCampaign, type RunNetwork } from './network';

const markerList = ['Glucose', 'HbA1c', 'LDL', 'HDL'] as const satisfies readonly Marker[];
const demoTrend: Record<(typeof markerList)[number], number[]> = {
  Glucose: [106, 100, 103, 96, 100, 94, 96, 91, 94],
  HbA1c: [5.6, 5.5, 5.6, 5.4, 5.4, 5.3, 5.3, 5.2, 5.2],
  LDL: [122, 116, 119, 112, 114, 110, 112, 106, 108],
  HDL: [50, 52, 51, 54, 53, 56, 54, 55, 57],
};
const demoDates = ['Dec 01', 'Dec 04', 'Dec 07', 'Dec 10', 'Dec 13', 'Dec 16', 'Dec 19', 'Dec 22', 'Dec 26'];
export function Trends({ readings, synthetic, compact = false }: { readings: Reading[]; synthetic?: boolean; compact?: boolean }) {
  const id = useId().replaceAll(':', '');
  const [marker, setMarker] = useState<(typeof markerList)[number]>('Glucose');
  const [range, setRange] = useState(30);
  const ordered = readings.filter(item => item.marker === marker).sort((a, b) => a.date.localeCompare(b.date));
  const lastDate = ordered.at(-1)?.date;
  const cut = lastDate ? new Date(new Date(lastDate).getTime() - (range - 1) * 86400000).toISOString().slice(0, 10) : '';
  const values = synthetic
    ? demoTrend[marker].map((value, index) => ({ label: demoDates[index], value })).slice(range === 7 ? -3 : 0)
    : ordered.filter(item => item.date >= cut).map(item => ({ label: formatDate(item.date), value: item.value }));
  const last = values.at(-1)?.value;
  const first = values[0]?.value;
  const change = last !== undefined && first !== undefined && values.length >= 2 ? +(last - first).toFixed(2) : undefined;
  return <section className={`panel trends ${compact ? 'trends-compact' : ''}`}>
    <div className="panel-head"><div><h2>Biomarker trends</h2><p>{synthetic ? 'Synthetic metabolic baseline' : 'Readings saved to this health vault'}</p></div>
      <div className="segmented" aria-label="Chart range">{[7, 30, 90].map(days =>
        <button key={days} aria-pressed={range === days} onClick={() => setRange(days)}>{days}D</button>)}</div></div>
    <div className="chart-options">{markerList.map(item => <button key={item} className={marker === item ? 'selected' : ''} aria-pressed={marker === item} onClick={() => setMarker(item)}>{item === 'Glucose' ? 'Fasting glucose' : item}</button>)}</div>
    {last !== undefined ? <>
      <div className="chart-value"><strong>{last}</strong><span>{markerUnits[marker]}</span>
        {change !== undefined && <span className="change">{change < 0 ? <ArrowDownRight size={13} /> : <TrendingUp size={13} />}{change > 0 ? '+' : ''}{change} over period</span>}</div>
      <div className="chart" role="img" aria-label={`${marker} trend, ${values.map(point => `${point.label}: ${point.value}`).join(', ')}`}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart data={values} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#89e4c4" stopOpacity={0.24} /><stop offset="100%" stopColor="#89e4c4" stopOpacity={0.015} /></linearGradient></defs>
            <CartesianGrid vertical={false} stroke="#292f2d" strokeDasharray="4 5" />
            <XAxis dataKey="label" axisLine={false} tickLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={22} fontSize={10} stroke="#a4b1ac" />
            <YAxis width={38} domain={['auto', 'auto']} tickCount={4} axisLine={false} tickLine={false} fontSize={10} stroke="#a4b1ac" />
            <Tooltip contentStyle={{ background: '#171e1c', border: '1px solid #35433e', borderRadius: 8 }} labelStyle={{ color: '#eff7f3' }} />
            <Area type="monotone" dataKey="value" name={marker} stroke="#92e7c8" fill={`url(#${id})`} strokeWidth={2} dot={values.length === 1} activeDot={{ r: 5 }} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </> : <div className="chart-empty">No {marker} readings saved for this view.</div>}
  </section>;
}

const demoEnd = '2026-12-26';
const sleepSamples = [7.1, 6.6, 7.4, 7.8, 6.9, 7.2, 8, 7.6, 7.2, 7.4];
const stepSamples = [6900, 9100, 7300, 10820, 6560, 7320, 9420, 10420, 8260, 8420];
const checkInKinds = ['Sleep', 'Movement', 'Nutrition', 'Habit'] as const;

type Signal = {
  title: string; value: string; unit: string; progress?: number; note: string;
  color: 'mint' | 'violet'; icon: typeof Moon;
  history: { date: string; value: number }[];
  logs: Log[];
  isDemo: boolean;
  target: number;
};

function dateOffset(date: string, days: number) {
  return new Date(new Date(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

function checkIns(logs: Log[], date: string, isDemo: boolean) {
  if (isDemo) return checkInKinds.filter(kind => kind !== 'Habit' && (kind !== 'Nutrition' || Number(date.slice(-2)) % 3 !== 0));
  return checkInKinds.filter(kind => logs.some(log => log.date === date && log.kind === kind));
}

function buildSignal(kind: 'Sleep' | 'Movement', date: string, logs: Log[], isDemo: boolean): Signal {
  const sleep = kind === 'Sleep';
  const target = sleep ? 8 : 10000;
  const samples = sleep ? sleepSamples : stepSamples;
  const history = Array.from({ length: 7 }, (_, index) => {
    const day = dateOffset(date, index - 6);
    const offset = Math.round((new Date(day).getTime() - new Date(demoEnd).getTime()) / 86_400_000);
    return { date: day, value: isDemo ? samples.at(offset - 1) ?? 0 : logs.filter(log => log.date === day && log.kind === kind).length };
  });
  const today = history.at(-1)!.value;
  return {
    title: kind, value: today ? new Intl.NumberFormat('en-US').format(today) : '—',
    unit: isDemo ? sleep ? 'hrs' : 'steps' : 'logs',
    progress: isDemo ? Math.min(100, Math.round(today / target * 100)) : undefined,
    note: isDemo ? sleep ? 'of an 8-hour target' : 'of a 10,000-step target' : today ? 'Saved on this device' : 'No entries for this day',
    color: sleep ? 'mint' : 'violet', icon: sleep ? Moon : Footprints,
    history, target, isDemo,
    logs: logs.filter(log => log.kind === kind && log.date === date),
  };
}

function BiomeAgeDial({ years }: { years?: number }) {
  const marks = 74;
  return <div className="goal-dial">
    <svg viewBox="0 0 320 211" aria-hidden="true">
      {Array.from({ length: marks }, (_, index) => {
        const angle = (157.5 + 225 * index / (marks - 1)) * Math.PI / 180;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        const inside = index % 6 === 0 ? 126 : 131;
        const point = (center: number, direction: number, radius: number) => (center + direction * radius).toFixed(4);
        return <line key={index} x1={point(160, x, inside)} y1={point(154, y, inside)}
          x2={point(160, x, 146)} y2={point(154, y, 146)}
          stroke="currentColor" strokeWidth={index % 6 === 0 ? 2.1 : 1.5}
          className={years === undefined ? 'goal-mark' : 'goal-mark-filled'} />;
      })}
    </svg>
    <div className="goal-number"><strong>{years === undefined ? '—' : <>{Math.round(years)}<small>yr</small></>}</strong><span>Biome Age</span></div>
  </div>;
}

function SignalDial({ signal }: { signal: Signal }) {
  const progress = signal.progress ?? 0;
  const shape = 'M 20 102 A 75 75 0 1 1 160 102';
  return <span className="signal-dial">
    <svg viewBox="0 -11 180 123" aria-hidden="true">
      <path d={shape} pathLength="100" className="signal-dial-track" />
      {progress > 0 && <path d={shape} pathLength="100" strokeDasharray={`${progress} 100`} className="signal-dial-fill" />}
    </svg>
    <span><strong>{signal.value}</strong> <small>{signal.unit}</small></span>
  </span>;
}

function SignalDetails({ signal, onClose }: { signal: Signal; onClose: () => void }) {
  const max = Math.max(signal.isDemo ? signal.target : 1, ...signal.history.map(item => item.value));
  return <Modal title={signal.title} description={signal.isDemo ? 'Seven days of synthetic demo data.' : 'Seven days of entries from this health vault.'} onClose={onClose}>
    <div className={`metric-detail metric-${signal.color}`}>
      <SignalDial signal={signal} /><p>{signal.progress !== undefined && <strong>{signal.progress}% </strong>}{signal.note}</p>
      <div className="history-bars" role="img" aria-label={signal.history.map(item => `${formatDate(item.date)}: ${item.value} ${signal.unit}`).join(', ')}>
        {signal.history.map(({ date, value }) => <div key={date} title={`${formatDate(date)} · ${value} ${signal.unit}`}>
          <div className="history-bar-track"><i style={{ height: `${value / max * 100}%` }} /></div>
          <small>{date.slice(-2)}</small>
        </div>)}
      </div>
      {signal.logs.length > 0 && <ul className="metric-log-list">{signal.logs.map(log => <li key={log.id}>{log.detail}</li>)}</ul>}
      <Link href="/health#daily-logs" className="button secondary" onClick={onClose}>Open daily logs <ArrowUpRight size={15} /></Link>
    </div>
  </Modal>;
}

function RoutineBalance({ logs, date, demo }: { logs: Log[]; date: string; demo: boolean }) {
  const week = Array.from({ length: 7 }, (_, index) => checkIns(logs, dateOffset(date, index - 6), demo));
  const palette = ['#9ce7ca', '#bfb7f3', '#9dc9e6', '#e7cf99'];
  const routines = checkInKinds.map((kind, index) => ({
    kind, count: week.filter(day => day.includes(kind)).length, color: palette[index],
  }));
  return <div className="routine-balance">
    <svg viewBox="0 0 112 112" aria-hidden="true">
      {routines.map(({ kind, count, color }, index) => <g key={kind} stroke={color} strokeWidth="6" fill="none">
        <circle cx="56" cy="56" r={46 - 10 * index} opacity=".19" />
        {count > 0 && <circle cx="56" cy="56" r={46 - 10 * index} pathLength="100"
          transform="rotate(-90 56 56)" strokeDasharray={`${100 * count / 7} 100`} strokeLinecap="round" />}
      </g>)}
    </svg>
    <div><h3>Last 7 days</h3><ul>
      {routines.map(({ kind, count, color }) => <li key={kind}><i style={{ background: color }} />{kind}<b>{count}/7</b></li>)}
    </ul></div>
  </div>;
}

const fallbackClinics: ClinicListing[] = [
  { id: 'demo-provider', name: 'Bios demo clinic', standard: defaultPolicy.standard, threshold: 5, region: defaultPolicy.region, windows: [...defaultPolicy.windows], interested: 0 },
  { id: 'demo-provider-b', name: 'Northline Lab', standard: defaultPolicy.standard, threshold: 5, region: defaultPolicy.region, windows: [...defaultPolicy.windows], interested: 0 },
];

function clinicTitle(clinic: ClinicListing, index: number) {
  if (clinic.id === 'demo-provider' || clinic.name === 'Mitra Diagnostics' || /^bios demo clinic$/i.test(clinic.name) || (!clinic.name && index === 0)) return 'Bios demo clinic';
  return clinic.name;
}

function clinicCards(clinics: ClinicListing[] | undefined) {
  const listed = clinics?.length ? clinics : fallbackClinics;
  const titles = new Set(listed.map((clinic, index) => clinicTitle(clinic, index)));
  if (listed.length >= 2) return listed;
  return [...listed, ...fallbackClinics.filter(item => !listed.some(clinic => clinic.id === item.id) && !titles.has(clinicTitle(item, 1)))].slice(0, 2);
}

function ClinicDealCard({ clinic, index, campaign, busy, dealing, onDeal }: {
  clinic: ClinicListing; index: number; campaign: ReturnType<typeof activeMemberCampaign>; busy: boolean; dealing: boolean; onDeal: () => void;
}) {
  const title = clinicTitle(clinic, index);
  const offer = campaign?.offered.find(item => item.provider === clinic.id);
  const price = offer?.price ?? clinic.standard;
  const place = `${clinic.region} · ${clinic.windows[0] ?? defaultPolicy.windows[0]}`;
  const selected = campaign?.mine?.clinic === clinic.id || (!campaign?.mine?.clinic && Boolean(campaign) && index === 0);
  const matched = clinic.interested >= 2;
  const target = Math.max(clinic.threshold, 5);
  const almost = clinic.interested >= target - 1 || clinic.interested / target >= 0.6;
  const hot = matched && almost;
  const headingId = `suggested-clinic-${clinic.id}`;
  const negotiating = selected && !offer;

  return <article className={`suggested-service ${hot ? 'is-hot' : ''}`} aria-labelledby={headingId}>
    <div className="suggested-service-copy">
      <p className="suggested-service-kicker">{hot ? 'Hot deal' : 'Suggested clinic'}</p>
      <h2 id={headingId}>{title}</h2>
      <p className="suggested-service-panel">{service.title}</p>
      <p className="suggested-service-place">{place}</p>
    </div>
    <div className="suggested-service-deal">
      <p className="suggested-service-price"><strong>{money(price / 100)}</strong><span>{offer ? 'Group quote' : 'List price'}</span></p>
      {selected ? <Link className="button suggested-service-cta" href="/campaigns">{negotiating ? 'Agent dealing' : 'View deal'} <ArrowRight size={16} /></Link>
        : <button type="button" className="button suggested-service-cta" disabled={busy || dealing} onClick={onDeal} aria-label={`Deal with ${title}`}>Deal <ArrowRight size={16} /></button>}
    </div>
    {selected && !offer && <div className="clinic-deal-orb" role="status" aria-label="Your agent is negotiating with the clinic agent"><i /></div>}
    {selected && offer && <p className="agent-deal-status" role="status">Your agent returned a group price.</p>}
    {matched && <div className="clinic-campaign" aria-label={`${title} collective campaign`}>
      <div className="clinic-campaign-top">
        <p>Blood Test Collective Campaign</p>
        <span className={`clinic-campaign-badge ${hot ? 'is-hot' : ''}`}>{hot ? 'Hot deal' : 'Waiting'}</span>
      </div>
      <p className="clinic-campaign-count"><strong>{clinic.interested}/{target}</strong><span>Interested Members</span></p>
      <div className="clinic-campaign-bar" role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(clinic.interested, target)} aria-label={`${clinic.interested} of ${target} interested members`}>
        <i style={{ width: `${Math.min(100, clinic.interested / target * 100)}%` }} />
      </div>
    </div>}
  </article>;
}

function SuggestedService({ data, busy, run }: { data: Snapshot; busy: boolean; run: RunNetwork }) {
  const router = useRouter();
  const [dealing, setDealing] = useState<string>();
  const campaign = data.network.campaigns.find(item => item.closesAt > Date.now() && item.mine) ?? activeMemberCampaign(data.network.campaigns);
  const clinics = clinicCards(data.network.clinics);
  const profile = useLiveQuery(() => vault(data.account.id).questionnaires.get('profile'), [data.account.id]);
  const savedBudget = Number(profile?.budget);
  const budget = Math.round((savedBudget > 0 && savedBudget <= 10000 ? savedBudget : 1500) * 100);

  async function deal(clinic: ClinicListing) {
    if (busy || dealing) return;
    setDealing(clinic.id);
    try {
      if (!data.network.agent?.active && !await run({ type: 'connect' }, 'Agent connected.')) return;
      const joined = await run({
        type: 'join', region: clinic.region, window: clinic.windows[0] ?? defaultPolicy.windows[0],
        budget, consent: true, ...(data.network.clinics?.some(item => item.id === clinic.id) ? { clinic: clinic.id } : {}),
      }, 'Your agent is negotiating a group price.');
      if (joined) router.push('/campaigns');
    } finally { setDealing(undefined); }
  }

  return <section className="clinic-deals" aria-labelledby="clinic-deals">
    <div className="section-head"><h2 id="clinic-deals">Clinic deals</h2><span>One click lets your agent negotiate</span></div>
    <div className="clinic-stack">
      {clinics.map((clinic, index) => <ClinicDealCard key={clinic.id} clinic={clinic} index={index} campaign={campaign} busy={busy}
        dealing={dealing === clinic.id} onDeal={() => void deal(clinic)} />)}
    </div>
  </section>;
}

export function Overview({ data, demo, busy, run }: { data?: Snapshot; demo: boolean; busy: boolean; run: RunNetwork }) {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<'Sleep' | 'Movement'>();
  const calendarToday = new Date().toISOString().slice(0, 10);
  const today = demo ? demoEnd : calendarToday;
  const date = dateOffset(today, offset);
  const local = useLiveQuery(async () => {
    if (!data) return null;
    const db = vault(data.account.id);
    const [readings, goals, logs, plans, reports, profile] = await Promise.all([
      db.biomarkers.toArray(), db.healthGoals.toArray(), db.healthLogs.toArray(), db.longevityPlans.toArray(),
      db.labReports.toArray(), db.questionnaires.get('profile'),
    ]);
    return { readings, goals, logs, plans, reports, profile };
  }, [data?.account.id]);

  const firstName = data?.account.name.split(' ')[0] ?? (demo ? 'Alex' : undefined);
  const readings = local?.readings ?? [];
  const logs = local?.logs ?? [];
  const demoLogs = demo && logs.length === 0;
  const checked = checkIns(logs, date, demoLogs);
  const signals = [buildSignal('Sleep', date, logs, demoLogs), buildSignal('Movement', date, logs, demoLogs)];
  const detail = signals.find(signal => signal.title === selected);
  const age = local && biomeAge(local.readings, local.reports, local.profile?.birthDate, calendarToday);
  const booking = data?.network?.tickets.find(item => item.status !== 'Completed');

  return <div className="longevity-dashboard">
    <div className="overview-intro page-intro">
      <div><div className="overview-kicker"><span /> LONGEVITY TRACKER</div>
        <h1>Health Overview</h1><p>{firstName ? `Welcome back, ${firstName}.` : 'Your health at a glance.'} Track your daily routines and long-term trends.</p></div>
      <Link className="button secondary log-button" href="/health#add-reading"><Plus size={16} /> Log data</Link>
    </div>

    <div className="longevity-grid">
      <section className="forest-panel" aria-label="Biome Age estimate">
        <div className="forest-top"><span><Activity size={14} /> LONGEVITY ESTIMATE</span></div>
        <BiomeAgeDial years={age?.years} />
        <p className="goal-caption" aria-live="polite">{age
          ? <>Blood-based estimate · <time dateTime={age.date}>{formatDate(age.date)}, {age.date.slice(0, 4)}</time></>
          : 'Needs a birth date and nine blood results.'}</p>
        <div className="biome-actions">
          <Link className="button secondary" href="/health#biome-age-inputs">{age ? 'Update lab results' : 'Add lab results'} <ArrowUpRight size={15} /></Link>
          <a href="https://doi.org/10.1371/journal.pmed.1002760" target="_blank" rel="noreferrer">PhenoAge method</a>
        </div>
      </section>

      <section className="daily-stack" aria-labelledby="daily-signals">
        <div className="section-head"><h2 id="daily-signals">Daily signals</h2><Link href="/health#daily-logs">Daily logs <ChevronRight size={15} /></Link></div>
        <div className="signal-date">
          <div className="day-picker">
            <button onClick={() => setOffset(offset - 1)} disabled={offset <= (demoLogs ? -3 : -365)} aria-label="Previous day"><ChevronLeft size={17} /></button>
            <time dateTime={date} aria-live="polite">{offset === 0 ? 'Today' : formatDate(date)}</time>
            <button onClick={() => setOffset(offset + 1)} disabled={offset === 0} aria-label="Next day"><ChevronRight size={17} /></button>
          </div>
        </div>
        {signals.map(signal => <button key={signal.title} className={`panel signal-card metric-${signal.color}`} onClick={() => setSelected(signal.title === 'Sleep' ? 'Sleep' : 'Movement')}>
          <span className="signal-card-top"><span><signal.icon size={16} />{signal.title}</span><ChevronRight size={16} /></span>
          <SignalDial signal={signal} />
          <span className="signal-card-note">{signal.progress !== undefined && <strong>{signal.progress}% </strong>}{signal.note}</span>
        </button>)}
      </section>
    </div>

    {data && <SuggestedService data={data} busy={busy} run={run} />}

    <div className="longevity-grid lower-grid">
      <Trends readings={readings} synthetic={demo && readings.length === 0} />
      <section className="panel follow-up">
        <div className="section-head"><h2>Next steps</h2><Sparkles size={17} /></div>
        <Link className="next-step" href="/agent"><span className="rail-icon mint"><Sparkles size={17} /></span><span><b>{readings.length ? 'Review your baseline' : 'Set up your baseline'}</b><small>Personal Agent</small></span><ArrowUpRight size={15} /></Link>
        <Link className="next-step" href="/health#goals"><span className="rail-icon lavender"><Target size={17} /></span><span><b>{local?.plans.at(-1)?.title ?? 'Set a longevity goal'}</b><small>{local?.goals.filter(goal => goal.done).length ?? 0} completed</small></span><ArrowUpRight size={15} /></Link>
        {booking && <Link className="next-step" href="/agreements"><span className="rail-icon blue"><CalendarDays size={17} /></span><span><b>Lab booking</b><small>{booking.status}</small></span><ArrowUpRight size={15} /></Link>}
      </section>
    </div>

    <section className="panel check-in-list"><div className="section-head"><h2>Daily routines</h2><Link href="/health#daily-logs">Add a log <ArrowRight size={15} /></Link></div>
      <ul className="today-routines">{checkInKinds.map(kind => <li key={kind}><span className={`routine-state ${checked.includes(kind) ? 'is-done' : ''}`}>{checked.includes(kind) && <Check size={13} />}</span>{kind}</li>)}</ul>
      <RoutineBalance logs={logs} date={date} demo={demoLogs} />
      <p><LockKeyhole size={13} /> Your health records stay on this device.</p>
    </section>

    {detail && <SignalDetails signal={detail} onClose={() => setSelected(undefined)} />}
  </div>;
}
