import { Database } from "bun:sqlite";
import {
  AUTH_HEADER, Benefits, BookingRequest, BookingResponse, QuoteRequest, QuoteResponse, ReportResponse, signAgentRequest, toJson,
  type Delegated, type Domain,
} from "@plc/protocol/messages";
import type { Address, LocalAccount } from "viem";
import type { z } from "zod";

export type Lab = { id: string; url: string; provider: Address };

/**
 * The only file that sends anything off this machine. Each request body has a strict schema,
 * so an extra field throws instead of leaving. Every call is written to the disclosure log first.
 */
export function createOutbound(o: { db: Database; domain: Domain; agent: LocalAccount; now: () => number; fetch: typeof fetch }) {
  async function call<T extends z.ZodType>(lab: Lab, method: "GET" | "POST", path: string, body: string, fields: string[], response: T, auth?: Delegated): Promise<z.infer<T>> {
    o.db.query("INSERT INTO disclosures (at, recipient, request, fields) VALUES (?, ?, ?, ?)").run(
      o.now(), lab.id, `${method} ${path}`, JSON.stringify(auth ? [...fields, "wallet address", "agent address"] : fields));
    const headers: Record<string, string> = body ? { "content-type": "application/json" } : {};
    if (auth) {
      headers[AUTH_HEADER] = await signAgentRequest(o.domain, o.agent, auth, { provider: lab.provider, method, path, body }, o.now());
    }
    const res = await o.fetch(new URL(path, lab.url), {
      method, headers, body: body || undefined, redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) throw new LabError(res.status, text.slice(0, 200));
    return response.parse(JSON.parse(text));
  }

  const post = <S extends z.ZodType, T extends z.ZodType>(lab: Lab, path: string, schema: S, body: z.input<S>, response: T, auth: Delegated) =>
    call(lab, "POST", path, toJson(schema.parse(body)), Object.keys(body as object), response, auth);

  return {
    benefits: (lab: Lab, auth: Delegated) => call(lab, "GET", "/benefits", "", [], Benefits, auth),
    quote: (lab: Lab, auth: Delegated, body: z.input<typeof QuoteRequest>) => post(lab, "/quotes", QuoteRequest, body, QuoteResponse, auth),
    book: (lab: Lab, auth: Delegated, body: z.input<typeof BookingRequest>) => post(lab, "/bookings", BookingRequest, body, BookingResponse, auth),
    report: (lab: Lab, auth: Delegated, bookingId: string) =>
      call(lab, "GET", `/bookings/${encodeURIComponent(bookingId)}/report`, "", ["booking id"], ReportResponse, auth),
  };
}
export type Outbound = ReturnType<typeof createOutbound>;

export class LabError extends Error {
  readonly status: number;
  constructor(status: number, body: string) {
    super(`Lab answered ${status}: ${body}`);
    this.status = status;
  }
}
