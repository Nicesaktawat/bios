import { vault, type Goal, type Log, type Marker, type Questionnaire, type Reading, type Report } from './health';

type SeedProfile = {
  id: string;
  reportName: string;
  birthDate: string;
  labs: Record<Marker, number>;
  glucose: [number, number, number, number];
  sleep: number[];
  steps: number[];
  goals: string[];
  profile: Omit<Questionnaire, 'id' | 'birthDate' | 'lastCheckup'>;
};

const profiles: SeedProfile[] = [
  {
    id: 'riverside',
    reportName: 'Riverside synthetic baseline',
    birthDate: '1988-04-12',
    labs: { Glucose: 94, HbA1c: 5.2, LDL: 108, HDL: 57, Albumin: 4.5, Creatinine: 0.9, CRP: 0.8, Lymphocytes: 32, MCV: 89, RDW: 12.6, ALP: 64, WBC: 5.8 },
    glucose: [103, 99, 97, 94],
    sleep: [7.1, 6.8, 7.4, 7.6, 7.0, 7.3, 7.8, 7.5, 7.2, 7.4],
    steps: [6900, 9100, 7300, 10820, 6560, 7320, 9420, 10420, 8260, 8420],
    goals: ['Keep fasting glucose in range', 'Walk after dinner'],
    profile: { goals: 'Keep metabolic markers steady', sleep: 'About 7.5 hours', movement: '8,000+ steps', nutrition: 'Home-cooked dinners', constraints: 'Weekday mornings', budget: '1500' },
  },
  {
    id: 'harbor',
    reportName: 'Harbor synthetic baseline',
    birthDate: '1976-11-03',
    labs: { Glucose: 112, HbA1c: 5.8, LDL: 136, HDL: 44, Albumin: 4.2, Creatinine: 1.0, CRP: 2.1, Lymphocytes: 28, MCV: 92, RDW: 13.8, ALP: 78, WBC: 6.7 },
    glucose: [121, 118, 115, 112],
    sleep: [6.0, 5.8, 6.4, 6.1, 6.5, 6.2, 6.6, 6.0, 6.3, 6.2],
    steps: [4200, 5100, 4800, 5600, 3900, 4700, 5300, 5000, 4600, 5100],
    goals: ['Bring fasting glucose down', 'Add a 20-minute walk'],
    profile: { goals: 'Improve glucose and lipids', sleep: 'Around 6 hours', movement: 'Under 6,000 steps', nutrition: 'Late work dinners', constraints: 'Evenings only', budget: '1800' },
  },
  {
    id: 'cedar',
    reportName: 'Cedar synthetic baseline',
    birthDate: '1994-07-21',
    labs: { Glucose: 89, HbA1c: 5.0, LDL: 96, HDL: 62, Albumin: 4.7, Creatinine: 0.8, CRP: 0.5, Lymphocytes: 34, MCV: 88, RDW: 12.2, ALP: 58, WBC: 5.4 },
    glucose: [96, 93, 91, 89],
    sleep: [7.8, 8.0, 7.6, 8.2, 7.9, 8.1, 8.3, 7.7, 8.0, 8.1],
    steps: [9800, 11200, 10400, 12100, 9600, 10800, 11500, 11900, 10700, 11200],
    goals: ['Keep sleep above 8 hours', 'Hold weekly step average'],
    profile: { goals: 'Maintain current baseline', sleep: 'About 8 hours', movement: '11,000 steps', nutrition: 'High-protein meals', constraints: 'Weekend mornings', budget: '1400' },
  },
  {
    id: 'maple',
    reportName: 'Maple synthetic baseline',
    birthDate: '1969-02-18',
    labs: { Glucose: 101, HbA1c: 5.5, LDL: 124, HDL: 49, Albumin: 4.3, Creatinine: 1.1, CRP: 1.4, Lymphocytes: 29, MCV: 91, RDW: 13.4, ALP: 72, WBC: 6.2 },
    glucose: [109, 106, 104, 101],
    sleep: [6.6, 6.9, 6.5, 7.0, 6.7, 6.8, 7.1, 6.4, 6.9, 6.8],
    steps: [6100, 7400, 6800, 7900, 6400, 7100, 7600, 7000, 6900, 7300],
    goals: ['Schedule the next metabolic panel', 'Keep a consistent bedtime'],
    profile: { goals: 'Follow up on cholesterol', sleep: 'About 7 hours', movement: '7,000 steps', nutrition: 'Lower refined carbs', constraints: 'Weekday evenings', budget: '1600' },
  },
];

const demoProfile: Record<string, number> = {
  member: 0, guest: 1, 'member-c': 2,
  'demo-member': 0, 'demo-guest': 1, 'demo-member-c': 2,
};

function hashAccount(account: string) {
  let hash = 2166136261;
  for (let index = 0; index < account.length; index++) {
    hash ^= account.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function seedProfileFor(account: string) {
  return profiles[demoProfile[account] ?? hashAccount(account) % profiles.length];
}

function isoDate(daysAgo: number) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

export function parseSleepHours(detail: string) {
  const match = detail.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/i);
  return match ? Number(match[1]) : undefined;
}

export function parseSteps(detail: string) {
  const match = detail.replaceAll(',', '').match(/(\d+(?:\.\d+)?)\s*steps?\b/i);
  return match ? Number(match[1]) : undefined;
}

export async function seedVault(account: string) {
  const db = vault(account);
  const seed = seedProfileFor(account);
  const reportId = `seed-${seed.id}`;
  if ((await db.labReports.toArray()).some(report => report.id.startsWith('seed-'))) return seed;

  const labDate = isoDate(2);
  const glucoseDates = [...[25, 18, 11].map(isoDate), labDate];
  const readings: Reading[] = [
    ...seed.glucose.map((value, index) => ({
      id: `${reportId}/Glucose/${glucoseDates[index]}`, marker: 'Glucose' as const, value, date: glucoseDates[index], reportId,
    })),
    ...(['HbA1c', 'LDL', 'HDL', 'Albumin', 'Creatinine', 'CRP', 'Lymphocytes', 'MCV', 'RDW', 'ALP', 'WBC'] as const).map(marker => ({
      id: `${reportId}/${marker}/${labDate}`, marker, value: seed.labs[marker], date: labDate, reportId,
    })),
  ];
  const logs: Log[] = seed.sleep.flatMap((hours, index) => {
    const date = isoDate(seed.sleep.length - 1 - index);
    const steps = seed.steps[index];
    return [
      { id: `${reportId}/sleep/${date}`, kind: 'Sleep', detail: `${hours} hours`, date },
      { id: `${reportId}/movement/${date}`, kind: 'Movement', detail: `${steps.toLocaleString('en-US')} steps`, date },
      ...(index % 2 === 0 ? [{ id: `${reportId}/nutrition/${date}`, kind: 'Nutrition' as const, detail: 'Prepared synthetic meal log', date }] : []),
      ...(index % 3 !== 0 ? [{ id: `${reportId}/habit/${date}`, kind: 'Habit' as const, detail: 'Prepared synthetic habit log', date }] : []),
    ];
  });
  const goals: Goal[] = seed.goals.map((title, index) => ({ id: `${reportId}/goal/${index}`, title, done: index === 0 }));
  const report: Report = { id: reportId, name: seed.reportName, date: labDate, source: 'Synthetic' };

  await db.transaction('rw', db.labReports, db.biomarkers, db.healthLogs, db.healthGoals, db.questionnaires, async () => {
    if (await db.labReports.get(reportId)) return;
    await db.labReports.add(report);
    await db.biomarkers.bulkPut(readings);
    await db.healthLogs.bulkPut(logs);
    await db.healthGoals.bulkPut(goals);
    const current = await db.questionnaires.get('profile');
    await db.questionnaires.put({
      id: 'profile',
      goals: current?.goals || seed.profile.goals,
      lastCheckup: current?.lastCheckup || labDate,
      sleep: current?.sleep || seed.profile.sleep,
      movement: current?.movement || seed.profile.movement,
      nutrition: current?.nutrition || seed.profile.nutrition,
      constraints: current?.constraints || seed.profile.constraints,
      budget: current?.budget || seed.profile.budget,
      birthDate: current?.birthDate || seed.birthDate,
    });
  });
  return seed;
}
