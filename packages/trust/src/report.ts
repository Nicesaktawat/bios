// The report goes from the lab straight to the member. The chain only gets a salted commitment to it,
// sent by the lab's own wallet, which proves who wrote the report without another signature.
import { newSalt, saltedCommitment } from "@plc/protocol/chain";
import { keccak256, stringToHex, type Hex } from "viem";
import { z } from "zod";
import { zBytes32 } from "./ticket.ts";

export const LabReport = z.strictObject({
  agreementId: zBytes32,
  collectedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  synthetic: z.literal(true),
  results: z.array(z.strictObject({ item: z.string().max(40), value: z.number().finite(), unit: z.string().max(20) })).max(50),
});
export type LabReport = z.infer<typeof LabReport>;

/** `text` is the exact string that was committed to. `salt` must stay as private as the report. */
export const SealedReport = z.strictObject({ text: z.string().max(20_000), salt: zBytes32 });
export type SealedReport = z.infer<typeof SealedReport>;

const commitmentOf = (r: SealedReport) => saltedCommitment(r.salt, keccak256(stringToHex(r.text)));

/** For the lab agent. Send `evidenceCommitment` with `labActions().submitEvidence`, and `sealed` only to the member. */
export function sealReport(report: LabReport) {
  const sealed: SealedReport = { text: JSON.stringify(LabReport.parse(report)), salt: newSalt() };
  return { sealed, evidenceCommitment: commitmentOf(sealed) };
}

/** Runs on the member's device. `ordered` is `ticket.details.items`, `evidenceCommitment` comes from the chain. */
export function checkReport(sealed: SealedReport, o: { agreementId: Hex; evidenceCommitment: Hex; ordered: string[] }) {
  if (commitmentOf(sealed) !== o.evidenceCommitment) throw new Error("This is not the report the lab committed to on chain");
  const report = LabReport.parse(JSON.parse(sealed.text));
  if (report.agreementId !== o.agreementId.toLowerCase()) throw new Error("This report is for another booking");
  const missing = o.ordered.filter((item) => !report.results.some((r) => r.item === item));
  return { report, missing, complete: missing.length === 0 };
}
