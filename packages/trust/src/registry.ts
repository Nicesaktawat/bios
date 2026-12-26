import type { Hex } from "viem";
import { agreementProblems, type Agreement, type SignedAgreement, type TrustDomain } from "./agreement.ts";

export const STATUSES = ["None", "Active", "Completed", "Disputed", "Upheld", "Rejected"] as const;
export type Status = (typeof STATUSES)[number];

/** What this package needs from the registry contract. The real one replaces `fakeRegistry` when it exists. */
export type Registry = {
  status(id: Hex): Promise<Status>;
  /** Anyone may send it, because both signatures are inside. */
  record(signed: SignedAgreement): Promise<void>;
};

/** SIMULATED: keeps agreements in memory. For tests and for building the UI before the contract is ready. */
export function fakeRegistry(domain: TrustDomain): Registry & { set(id: Hex, status: Status): void; seen: Agreement[] } {
  const statuses = new Map<Hex, Status>();
  const seen: Agreement[] = [];
  return {
    seen,
    status: async (id) => statuses.get(id) ?? "None",
    async record(signed) {
      const problems = await agreementProblems(domain, signed);
      if (problems.length) throw new Error(problems.join(". "));
      if (statuses.has(signed.agreement.id)) throw new Error("Agreement exists");
      statuses.set(signed.agreement.id, "Active");
      seen.push(signed.agreement); // only the public part, like the contract
    },
    set: (id, status) => { statuses.set(id, status); },
  };
}
