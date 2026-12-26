// Lets a member talk to their own agent through an assistant such as Claude.
// The assistant is not on this machine, so it never gets lab values, the health plan or reports,
// not even which offer fits the plan. It cannot sign: transactions wait for the member.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { formatUnits } from "viem";
import { z } from "zod";

const money = (units: string) => `${formatUnits(BigInt(units), 6)} test USDC (THB ${Number(units) / 1000} at demo scale)`;
const SIGN = "Nothing is paid yet. The member must approve and sign this on their own machine.";

type Json = any;
export type CallAgent = (method: "GET" | "POST", path: string, body?: unknown) => Promise<Json>;

export function createMcp(agent: CallAgent) {
  const server = new McpServer({ name: "longevity-agent", version: "0.1.0" });

  /** Logs the field names in the member's disclosure log before the assistant sees the values. */
  async function reply(tool: string, run: () => Promise<Record<string, unknown>>) {
    try {
      const result = await run();
      await agent("POST", "/disclosures", { request: `MCP ${tool}`, fields: Object.keys(result) });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text" as const, text: (error as Error).message }] };
    }
  }

  const choice = { labId: z.string().describe("From find_offers"), serviceId: z.string().describe("From find_offers") };

  server.registerTool("find_offers", {
    description: "Asks every known lab what this member can book as a treasury member. Lists all offers, cheapest first. It does not say which one suits the member's health; the member decides, with a professional if needed.",
    annotations: { readOnlyHint: true },
  }, () => reply("find_offers", async () => {
    const { offers, unavailableLabs } = await agent("GET", "/offers");
    return {
      offers: offers.toSorted((a: Json, b: Json) => Number(a.memberPrice) - Number(b.memberPrice)).map((o: Json) => ({
        labId: o.labId, lab: o.labName, serviceId: o.service.serviceId, title: o.service.title,
        priceAlone: money(o.service.standardPrice), memberPrice: money(o.memberPrice),
        group: { status: o.offer.status, joined: o.offer.count, stillNeeded: o.membersMissing }, alreadyJoined: o.committed,
        freeSlots: o.service.slots.filter((s: Json) => s.available).map((s: Json) => ({ id: s.id, date: new Date(s.startsAt * 1000).toISOString().slice(0, 10) })),
      })),
      unavailableLabs,
    };
  }));

  server.registerTool("join_group", {
    description: "Prepares joining a lab's group so the price can drop. Ask the member first. They still have to sign.",
    inputSchema: choice,
  }, (input) => reply("join_group", async () => {
    const { intents } = await agent("POST", "/commitments", input);
    return { toSign: intents.map((i: Json) => i.summary), next: SIGN };
  }));

  server.registerTool("negotiate", {
    description: "The member's agent bargains with the lab's agent and returns the agreed price. Works after the group price is fixed. Ask the member first. They still have to sign.",
    inputSchema: { ...choice, slot: z.string().optional().describe("A free slot id from find_offers. Defaults to the earliest") },
  }, (input) => reply("negotiate", async () => {
    const { rounds, terms, readable, intents } = await agent("POST", "/agreements", input);
    return {
      rounds: rounds.map((r: Json) => ({ ourOffer: money(r.bid), labAnswer: r.counter ? money(r.counter) : "agreed" })),
      agreedPrice: money(terms.price), slot: readable.slot, toSign: intents.map((i: Json) => i.summary), next: SIGN,
    };
  }));

  server.registerTool("status", {
    description: "Treasury balance, bookings, and what is waiting for the member's signature.",
    annotations: { readOnlyHint: true },
  }, () => reply("status", async () => {
    const [balance, agreements, pending] = await Promise.all([agent("GET", "/balance"), agent("GET", "/agreements"), agent("GET", "/pending")]);
    return {
      balance: { available: money(balance.available), reserved: money(balance.reserved) },
      bookings: agreements.map((a: Json) => ({ labId: a.labId, title: a.title, slot: a.slot, price: money(a.price), status: a.status, ticket: a.ticket })),
      waitingForSignature: pending.flatMap((p: Json) => p.intents.map((i: Json) => i.summary)),
    };
  }));

  return server;
}

if (import.meta.main) {
  const base = new URL(process.env.AGENT_URL ?? "http://127.0.0.1:4101");
  if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("AGENT_URL must be the agent on this machine");
  await createMcp(async (method, path, body) => {
    const res = await fetch(new URL(path, base), {
      method, headers: { "x-plc-queue": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => { throw new Error("The personal agent is not running"); });
    const json = await res.json() as Json;
    if (!res.ok) throw new Error(json.error);
    return json;
  }).connect(new StdioServerTransport());
}
