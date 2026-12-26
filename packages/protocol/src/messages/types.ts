import { isAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import type { Terms as ChainTerms } from "../chain/terms.ts";

// Wire format: uint256 and uint64 are decimal strings, smaller integers are numbers.
export const zAddress = z.string().refine((v) => isAddress(v), "not an address").transform((v) => v as Address);
export const zBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((v) => v.toLowerCase() as Hex);
export const zHex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((v) => v as Hex);
export const zUint = z.union([z.string().regex(/^\d{1,78}$/), z.bigint().nonnegative()]).transform((v) => BigInt(v));

/** JSON with bigints as decimal strings. */
export const toJson = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));

/** JSON form of the chain package's `Terms`. */
export const TermsMessage = z.strictObject({
  agreementId: zBytes32,
  member: zAddress,
  provider: zAddress,
  commitmentId: zUint,
  price: zUint,
  feeBps: z.number().int().min(0).max(10_000),
  quoteExpiry: zUint,
  cancelBy: zUint,
  deliverBy: zUint,
  reviewWindow: z.number().int().min(0).max(0xffffffff),
  termsCommitment: zBytes32,
}) satisfies z.ZodType<ChainTerms>;

export const AgentDelegation = z.strictObject({ member: zAddress, agent: zAddress, expiresAt: zUint });
export type AgentDelegation = z.infer<typeof AgentDelegation>;

export const Slot = z.strictObject({ id: z.string().max(64), startsAt: z.number().int(), available: z.boolean() });

/** What anyone can see. */
export const PublicService = z.strictObject({
  serviceId: z.string().max(64),
  title: z.string().max(120),
  items: z.array(z.string().max(64)).min(1).max(50),
  standardPrice: zUint,
  slots: z.array(Slot).max(100),
  evidence: z.string().max(300),
  cancellation: z.string().max(300),
});
/** What treasury members get: a group offer, and slots that can include member-only ones. */
export const Service = z.strictObject({ ...PublicService.shape, offerId: zUint });
export type Service = z.infer<typeof Service>;

const listing = <T extends z.ZodType>(service: T) =>
  z.strictObject({ provider: zAddress, name: z.string().max(120), services: z.array(service).max(100) });
export const Catalog = listing(PublicService);
export const Benefits = listing(Service);
export type Benefits = z.infer<typeof Benefits>;

export const QuoteRequest = z.strictObject({ commitmentId: zUint, slot: z.string().max(64), targetPrice: zUint.optional() });

/** What the salted termsCommitment covers. Sent as an exact string so both sides hash the same bytes. */
export const ReadableTerms = z.strictObject({
  agreementId: zBytes32,
  serviceId: z.string(),
  title: z.string(),
  items: z.array(z.string()),
  slot: z.string(),
  startsAt: z.number().int(),
  evidence: z.string(),
  cancellation: z.string(),
});
export type ReadableTerms = z.infer<typeof ReadableTerms>;

export const QuoteResponse = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("terms"), terms: TermsMessage, signature: zHex, readable: z.string().max(5000), salt: zBytes32 }),
  z.strictObject({ kind: z.literal("counter"), price: zUint }),
]);

export const BookingRequest = z.strictObject({ agreementId: zBytes32 });
export const ReportRequest = z.strictObject({ bookingId: z.string().max(64) });
export const BookingResponse = z.strictObject({ bookingId: z.string().max(64), ticket: z.string().max(64) });

export const LabReport = z.strictObject({
  agreementId: zBytes32,
  serviceId: z.string(),
  collectedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  synthetic: z.literal(true),
  results: z.array(z.strictObject({ item: z.string(), value: z.number().finite(), unit: z.string() })),
});
export type LabReport = z.infer<typeof LabReport>;

/** `report` is the exact JSON string that was signed. */
export const ReportResponse = z.strictObject({ report: z.string().max(50_000), salt: zBytes32, signature: zHex });
