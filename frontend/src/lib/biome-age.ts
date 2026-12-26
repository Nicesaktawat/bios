import { isCalendarDate, type Marker, type Reading, type Report } from './health';

export const biomeMarkers = {
  Glucose: 'Fasting glucose', Albumin: 'Albumin', Creatinine: 'Creatinine', CRP: 'C-reactive protein',
  Lymphocytes: 'Lymphocytes', MCV: 'Mean cell volume (MCV)', RDW: 'RDW-CV', ALP: 'Alkaline phosphatase', WBC: 'White blood cell count',
} satisfies Partial<Record<Marker, string>>;

export const biomeMarkerKeys = Object.keys(biomeMarkers) as (keyof typeof biomeMarkers)[];

export function ageOn(birthDate: string, date: string) {
  return Number(date.slice(0, 4)) - Number(birthDate.slice(0, 4)) - Number(date.slice(5) < birthDate.slice(5));
}

function phenoAge(labs: Record<keyof typeof biomeMarkers, number>, age: number) {
  const albumin = labs.Albumin * 10;
  const creatinine = labs.Creatinine * 88.4;
  const glucose = labs.Glucose / 18.0182;
  const crp = labs.CRP / 10;
  const predictor = -19.907 - 0.0336 * albumin + 0.0095 * creatinine + 0.1953 * glucose
    + 0.0954 * Math.log(crp) - 0.0120 * labs.Lymphocytes + 0.0268 * labs.MCV + 0.3306 * labs.RDW
    + 0.00188 * labs.ALP + 0.0554 * labs.WBC + 0.0804 * age;

  // PLOS Medicine correction, doi:10.1371/journal.pmed.1002760. Substitute the
  // survival expression directly so that rounding mortality to 0 or 1 cannot break the logarithm.
  return 141.50 + (Math.log(0.00553 * 1.51714 / 0.0076927) + predictor) / 0.09165;
}

export function biomeAge(readings: Reading[], reports: Report[], birthDate: string | undefined, today: string) {
  if (!birthDate || !isCalendarDate(birthDate)) return undefined;
  const reportSources = new Map(reports.map(report => [report.id, report.source]));
  const days = new Map<string, Reading[]>();
  for (const item of readings) {
    if (!Object.hasOwn(biomeMarkers, item.marker) || !isCalendarDate(item.date) || item.date > today) continue;
    if (item.reportId && !['CSV', 'Manual', 'Synthetic'].includes(reportSources.get(item.reportId) ?? '')) continue;
    const day = days.get(item.date) ?? [];
    day.push(item);
    days.set(item.date, day);
  }
  for (const date of [...days.keys()].sort().reverse()) {
    const chronologicalAge = ageOn(birthDate, date);
    if (chronologicalAge < 20) continue;
    const day = days.get(date)!;
    const manualPanel = day.filter(item => reportSources.get(item.reportId ?? '') === 'Manual');
    const panel = manualPanel.length ? manualPanel : day;
    const entries = biomeMarkerKeys.map(marker => {
      const values = new Set(panel.filter(item => item.marker === marker).map(item => item.value));
      return [marker, values.size === 1 ? [...values][0] : NaN] as const;
    });
    if (entries.some(([, value]) => !Number.isFinite(value) || value <= 0)) continue;
    const labs = Object.fromEntries(entries) as Parameters<typeof phenoAge>[0];
    if (labs.Lymphocytes > 100 || labs.RDW > 100) continue;
    const years = phenoAge(labs, chronologicalAge);
    if (years > 0 && years <= 150) return { years, chronologicalAge, date };
  }
}
