import { z } from "zod";

// Everything in this file runs on the member's machine. Nothing here may be sent anywhere.

export type HealthRecord = { takenOn: string; marker: string; value: number; unit: string };

/** General adult reference ranges. They only decide whether to suggest a follow-up, never what it means. */
export const MARKERS: Record<string, { label: string; unit: string; low: number; high: number }> = {
  glucose_fasting: { label: "Fasting glucose", unit: "mg/dL", low: 70, high: 99 },
  hba1c: { label: "HbA1c", unit: "%", low: 4, high: 5.6 },
};
export const GOALS = { metabolic_health: ["glucose_fasting", "hba1c"] } as const;
export type Goal = keyof typeof GOALS;
export const FOLLOW_UP_NOTE = "This is not a diagnosis. Discuss your results with a professional.";

const Row = z.tuple([
  z.iso.date(),
  z.string().refine((m) => Object.hasOwn(MARKERS, m), "unknown marker"),
  z.string().regex(/^\d+(\.\d+)?$/).transform(Number),
  z.string(),
]);

export function parseCsv(text: string): HealthRecord[] {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (header?.trim() !== "date,marker,value,unit") throw new Error("CSV header must be date,marker,value,unit");
  if (lines.length > 1000) throw new Error("CSV has too many rows");
  return lines.filter((l) => l.trim()).map((line, i) => {
    const row = Row.safeParse(line.split(",").map((cell) => cell.trim()));
    // Name the row only. Error text can end up in logs, so it must not repeat the value.
    if (!row.success) throw new Error(`CSV row ${i + 2} is invalid`);
    const [takenOn, marker, value, unit] = row.data;
    if (unit !== MARKERS[marker]!.unit) throw new Error(`CSV row ${i + 2} must use ${MARKERS[marker]!.unit}`);
    return { takenOn, marker, value, unit };
  });
}

const STALE_DAYS = 180;

export function buildPlan(goal: Goal, records: HealthRecord[], now: number) {
  return GOALS[goal].flatMap((marker) => {
    const { label, low, high } = MARKERS[marker]!;
    const latest = records.filter((r) => r.marker === marker).sort((a, b) => b.takenOn.localeCompare(a.takenOn))[0];
    const reason = !latest ? `No ${label} result yet`
      : latest.value < low || latest.value > high ? `Your last ${label} result is outside the general reference range`
      : now - Date.parse(latest.takenOn) / 1000 > STALE_DAYS * 86_400 ? `Your last ${label} result is more than 6 months old`
      : undefined;
    return reason ? [{ marker, reason, nextStep: `Consider a follow-up ${label} test`, note: FOLLOW_UP_NOTE }] : [];
  });
}
