import Dexie, { type EntityTable } from 'dexie';
import { parse } from 'papaparse';

export const markerUnits = {
  Glucose: 'mg/dL', HbA1c: '%', LDL: 'mg/dL', HDL: 'mg/dL',
  Albumin: 'g/dL', Creatinine: 'mg/dL', CRP: 'mg/L', 'Lymphocytes': '%',
  MCV: 'fL', RDW: '%', ALP: 'U/L', WBC: '10³/µL',
} as const;
export type Marker = keyof typeof markerUnits;
export type Reading = { id: string; marker: Marker; value: number; date: string; reportId?: string };
export type Report = { id: string; name: string; date: string; source: 'Synthetic' | 'CSV' | 'Manual' };
export type Goal = { id: string; title: string; done: boolean };
export type Log = { id: string; kind: 'Sleep' | 'Movement' | 'Nutrition' | 'Habit'; detail: string; date: string };
export type Memory = { id: string; role: 'user' | 'agent'; message: string; at: number; source?: 'local' | 'openai' };
export type Questionnaire = {
  id: 'profile'; goals: string; lastCheckup: string; sleep: string; movement: string; nutrition: string; constraints: string; budget: string; birthDate?: string;
};
/** Decrypts tickets and reports sent to this member. The private key cannot be exported from this browser. */
export type KeyRecord = { id: 'tickets'; pair: CryptoKeyPair };
/** Lab side: a report whose commitment may already be on chain, kept until the member has it. */
export type Draft = { id: string; sealed: { text: string; salt: string } };
export type Plan = { id: string; title: string; detail: string; at: number };

class HealthStore extends Dexie {
  biomarkers!: EntityTable<Reading, 'id'>;
  labReports!: EntityTable<Report, 'id'>;
  healthGoals!: EntityTable<Goal, 'id'>;
  healthLogs!: EntityTable<Log, 'id'>;
  longevityPlans!: EntityTable<Plan, 'id'>;
  questionnaires!: EntityTable<Questionnaire, 'id'>;
  personalAgentMemory!: EntityTable<Memory, 'id'>;
  keys!: EntityTable<KeyRecord, 'id'>;
  labDrafts!: EntityTable<Draft, 'id'>;

  constructor(account: string) {
    super(`bios-health-${encodeURIComponent(account)}`);
    this.version(1).stores({
      biomarkers: 'id, marker, date, reportId',
      labReports: 'id, date',
      healthGoals: 'id',
      healthLogs: 'id, date',
      longevityPlans: 'id, at',
      personalAgentMemory: 'id, at',
    });
    this.version(2).stores({ questionnaires: 'id' });
    this.version(3).stores({ keys: 'id', labDrafts: 'id' });
  }
}

const vaults = new Map<string, HealthStore>();
export function vault(account: string) {
  if (!vaults.has(account)) vaults.set(account, new HealthStore(account));
  return vaults.get(account)!;
}

export function isCalendarDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function reading(marker: string, rawValue: string | number, date: string, reportId?: string): Reading {
  if (!Object.hasOwn(markerUnits, marker)) throw new Error('Choose a supported biomarker.');
  const value = Number(rawValue);
  if (String(rawValue).trim() === '' || !Number.isFinite(value) || value <= 0 || value > 10000) throw new Error('Enter a positive reading.');
  if (!isCalendarDate(date)) throw new Error('Use a valid calendar date (YYYY-MM-DD).');
  return { id: crypto.randomUUID(), marker: marker as Marker, value, date, reportId };
}

export const sampleReadings = [
  { marker: 'Glucose', value: 103, date: '2026-12-01' },
  { marker: 'Glucose', value: 97, date: '2026-12-08' },
  { marker: 'Glucose', value: 100, date: '2026-12-15' },
  { marker: 'Glucose', value: 94, date: '2026-12-22' },
  { marker: 'HbA1c', value: 5.2, date: '2026-12-22' },
  { marker: 'LDL', value: 108, date: '2026-12-22' },
] as const;

export async function importSample(db: HealthStore) {
  const id = 'sample-baseline';
  await saveReport(db, { id, name: 'Synthetic metabolic baseline', date: '2026-12-22', source: 'Synthetic' },
    sampleReadings.map(item => reading(item.marker, item.value, item.date, id)));
}

/** Saves a lab report that was already checked against its commitment on chain. */
export async function importLabReport(db: HealthStore, id: string, report: { collectedAt: string; results: Array<{ item: string; value: number }> }) {
  await saveReport(db, { id, name: 'Synthetic fulfillment report', date: report.collectedAt, source: 'Synthetic' },
    report.results.map(result => reading(result.item, result.value, report.collectedAt, id)));
}

async function saveReport(db: HealthStore, report: Report, readings: Reading[]) {
  await db.transaction('rw', db.labReports, db.biomarkers, async () => {
    if (await db.labReports.get(report.id)) return;
    await db.labReports.add(report);
    await db.biomarkers.bulkAdd(readings);
  });
}

export async function importCsv(db: HealthStore, file: File) {
  if (file.size > 250000) throw new Error('Choose a CSV smaller than 250 KB.');
  const rows = parse<Record<string, string>>(await file.text(), { header: true, skipEmptyLines: 'greedy' });
  if (rows.errors.length || !rows.data.length || rows.data.length > 1000) throw new Error('Use 1–1,000 CSV rows with marker, value, date and optional unit.');
  const id = crypto.randomUUID();
  const readings = rows.data.map(row => {
    const result = reading(row.marker, row.value, row.date, id);
    if (row.unit && row.unit !== markerUnits[result.marker]) throw new Error(`Use ${markerUnits[result.marker]} for ${result.marker}.`);
    return result;
  });
  const date = readings.map(item => item.date).sort().at(-1)!;
  await saveReport(db, { id, name: file.name, date, source: 'CSV' }, readings);
}

export async function clearPrivateData(db: HealthStore) {
  await db.transaction('rw', db.tables, async () => {
    // The decryption key stays, or tickets and reports already paid for could never be opened.
    for (const table of db.tables) if (table.name !== 'keys') await table.clear();
  });
}

export async function exportPrivateData(db: HealthStore) {
  const records = await db.transaction('r', db.tables, async () => {
    return Object.fromEntries(await Promise.all(db.tables.filter(table => table.name !== 'keys').map(async table => [table.name, await table.toArray()])));
  });
  const url = URL.createObjectURL(new Blob([JSON.stringify(records, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'bios-private-export.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function preferences(message: string, readings: Reading[]) {
  const marker: Marker = /a1c/i.test(message) ? 'HbA1c' : /lipid|ldl/i.test(message) ? 'LDL' : 'Glucose';
  return { marker, points: readings.filter(item => item.marker === marker).sort((a, b) => a.date.localeCompare(b.date)).slice(-30) };
}

export function localAnswer(message: string, readings: Reading[]) {
  if (/provider|book|lab service|marketplace/i.test(message)) {
    return 'Open Campaigns to join a lab request and compare quotes. Your readings stay in your vault.';
  }
  const { marker, points } = preferences(message, readings);
  if (points.length < 2) return points.length
    ? `Your vault has one ${marker} reading. Import an earlier report to compare over time, or prepare your questions for a preventive-care visit.`
    : 'Your vault has no matching readings yet. Import the synthetic baseline from Health Vault and ask me to review your trends.';
  const first = points[0];
  const last = points[points.length - 1];
  return `You have ${points.length} ${marker} readings. The first was ${first.value} ${markerUnits[marker]} and the most recent was ${last.value} ${markerUnits[marker]}. I can save a plan to organize these results and prepare questions for a qualified clinician.`;
}
