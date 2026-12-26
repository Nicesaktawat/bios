import { Database } from "bun:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  AUTH_META, Benefits, BookingRequest, BookingResponse, QuoteRequest, QuoteResponse, ReportRequest, ReportResponse, signAgentRequest, toJson,
  toolRequest, type Delegated, type Domain,
} from "@plc/protocol/messages";
import type { Address, LocalAccount } from "viem";
import { z } from "zod";

/** `url` is where the lab agent runs. Its MCP server is at /mcp. */
export type Lab = { id: string; url: string; provider: Address };

const TIMEOUT = 10_000;
const Failure = z.object({ status: z.number(), error: z.string() });

/**
 * The only file that sends anything off this machine. It calls the tools of a lab's MCP server.
 * Each call has a strict schema, so an extra field throws instead of leaving.
 * Every call is written to the disclosure log first.
 */
export function createOutbound(o: { db: Database; domain: Domain; agent: LocalAccount; now: () => number; fetch: typeof fetch }) {
  async function call<S extends z.ZodType, T extends z.ZodType>(lab: Lab, tool: string, schema: S, input: z.input<S>, response: T, auth: Delegated): Promise<z.infer<T>> {
    const args = toJson(schema.parse(input));
    o.db.query("INSERT INTO disclosures (at, recipient, request, fields) VALUES (?, ?, ?, ?)").run(
      o.now(), lab.id, tool, JSON.stringify([...Object.keys(input as object), "wallet address", "agent address"]));
    const proof = await signAgentRequest(o.domain, o.agent, auth, toolRequest(lab.provider, tool, args), o.now());

    const client = new Client({ name: "personal-agent", version: "0.1.0" });
    let result;
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", lab.url), {
        fetch: (url, init) => o.fetch(url, { ...init, redirect: "error" }),
      }), { timeout: TIMEOUT });
      result = await client.callTool({ name: tool, arguments: JSON.parse(args), _meta: { [AUTH_META]: proof } }, undefined, { timeout: TIMEOUT });
    } catch {
      throw new LabError(503, "no answer");
    } finally {
      await client.close().catch(() => {});
    }
    const [content] = result.content as { type: string; text?: string }[];
    const body = JSON.parse(content?.text ?? "null");
    if (result.isError) {
      const failure = Failure.safeParse(body);
      throw failure.success ? new LabError(failure.data.status, failure.data.error.slice(0, 200)) : new LabError(502, "unreadable answer");
    }
    return response.parse(body);
  }

  return {
    benefits: (lab: Lab, auth: Delegated) => call(lab, "get_benefits", z.strictObject({}), {}, Benefits, auth),
    quote: (lab: Lab, auth: Delegated, input: z.input<typeof QuoteRequest>) => call(lab, "request_quote", QuoteRequest, input, QuoteResponse, auth),
    book: (lab: Lab, auth: Delegated, input: z.input<typeof BookingRequest>) => call(lab, "book", BookingRequest, input, BookingResponse, auth),
    report: (lab: Lab, auth: Delegated, bookingId: string) => call(lab, "get_report", ReportRequest, { bookingId }, ReportResponse, auth),
  };
}
export type Outbound = ReturnType<typeof createOutbound>;

export class LabError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(`Lab answered ${status}: ${message}`);
    this.status = status;
  }
}
