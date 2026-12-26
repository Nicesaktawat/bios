import type { OfferInput } from "@plc/protocol/chain";

export type LabService = {
  serviceId: string;
  title: string;
  items: string[];
  standardPrice: bigint;
  /** Private. Never sent to anyone. */
  floorPrice: bigint;
  evidence: string;
  cancellation: string;
  slots: { id: string; startsAt: number; capacity: number; membersOnly?: boolean }[];
  offer: Omit<OfferInput, "serviceRef" | "uncommitBy" | "closesAt" | "bookBy">;
};

const DAY = 86_400;

type Demo = Pick<LabService, "serviceId" | "title" | "items" | "standardPrice" | "floorPrice"> & { tierPrices: bigint[] };

const service = (now: number, { tierPrices, ...s }: Demo): LabService => ({
  ...s,
  evidence: "Signed report that contains every listed item",
  cancellation: "Free until the cancellation deadline in the signed terms",
  slots: [
    { id: "day-1", startsAt: now + DAY, capacity: 10 },
    { id: "day-2", startsAt: now + 2 * DAY, capacity: 10 },
    { id: "member-day-3", startsAt: now + 3 * DAY, capacity: 10, membersOnly: true },
  ],
  offer: { tierMinCounts: [1, 5, 10], tierPrices, minCommitments: 5, capacity: 30 },
});

/** Demo prices: 1 test USDC = THB 1,000. Not real labs or quotations. */
export const demoLabs = (now: number): { id: string; name: string; services: LabService[] }[] => [
  { id: "lab-1", name: "Lab 1 (synthetic)", services: [service(now, {
    serviceId: "metabolic-basic", title: "Basic metabolic check", items: ["glucose_fasting", "hba1c"],
    standardPrice: 1_500_000n, floorPrice: 1_050_000n, tierPrices: [1_500_000n, 1_300_000n, 1_100_000n],
  })] },
  { id: "lab-2", name: "Lab 2 (synthetic)", services: [service(now, {
    serviceId: "metabolic-check", title: "Metabolic check", items: ["glucose_fasting", "hba1c"],
    standardPrice: 1_450_000n, floorPrice: 1_100_000n, tierPrices: [1_450_000n, 1_270_000n, 1_150_000n],
  })] },
  { id: "lab-3", name: "Lab 3 (synthetic)", services: [service(now, {
    serviceId: "glucose-only", title: "Fasting glucose", items: ["glucose_fasting"],
    standardPrice: 600_000n, floorPrice: 400_000n, tierPrices: [600_000n, 500_000n, 450_000n],
  })] },
];

/** Synthetic values only. */
export const syntheticResults: Record<string, { value: () => number; unit: string }> = {
  glucose_fasting: { value: () => 85 + Math.floor(Math.random() * 25), unit: "mg/dL" },
  hba1c: { value: () => Number((5 + Math.random()).toFixed(1)), unit: "%" },
};
