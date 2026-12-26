import { Database } from "bun:sqlite";
import {
  chainReads, FEE_BPS, getDeployment, labActions, newAgreementId, newSalt, saltedCommitment, type Signer, type SupportedChainId, type Terms,
} from "@plc/protocol/chain";
import {
  AUTH_META, BookingRequest, digestOf, isLocalRequest, QuoteRequest, ReportRequest, reportTypedData, toJson, toolRequest, verifyAgentRequest,
  type LabReport, type ReadableTerms,
} from "@plc/protocol/messages";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { BaseError, ContractFunctionRevertedError, isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { z, ZodError } from "zod";
import { syntheticResults, type LabService } from "./catalog.ts";
import { respond } from "./negotiation.ts";

export type LabConfig = {
  name: string;
  client: PublicClient;
  /** The lab's own wallet. */
  signer: Signer;
  services: LabService[];
  dbPath: string;
  now?: () => number;
  /** Seconds the member has to accept or dispute. */
  reviewWindow?: number;
  /** Browser origins allowed to use the demo controls. */
  uiOrigins?: string[];
};

const QUOTE_TTL = 600;
const DAY = 86_400;

const refuse = (status: 400 | 401 | 403 | 404 | 409, message: string): never => {
  throw new HTTPException(status, { message });
};

/** `args` is the exact JSON the agent signed. */
type Call = { tool: string; args: string; auth?: string };

type QuoteRow = { agreement_id: Hex; commitment_id: string; member: Address; service_id: string; slot: string; price: string; expires_at: number };
type BookingRow = { id: string; agreement_id: Hex; member: Address; service_id: string; ticket: string; report: string | null; salt: Hex | null; signature: Hex | null };

export async function createLab(config: LabConfig) {
  const { client, signer, services } = config;
  const account = signer.account;
  const chainId = signer.chain.id as SupportedChainId;
  const domain = { chainId, escrow: getDeployment(chainId).escrow };
  const reads = chainReads(client, chainId);
  const actions = labActions(client, signer);
  // One wallet, so one transaction at a time. Parallel sends would pick the same nonce.
  let queue: Promise<unknown> = Promise.resolve();
  const send = <T>(run: () => Promise<T>): Promise<T> => {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  };
  const now = config.now ?? (() => Math.floor(Date.now() / 1000));
  const db = new Database(config.dbPath, { create: true, strict: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS offers (offer_id TEXT PRIMARY KEY, service_id TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS negotiations (commitment_id TEXT PRIMARY KEY, ask TEXT NOT NULL, counters INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS quotes (
      agreement_id TEXT PRIMARY KEY, commitment_id TEXT NOT NULL, member TEXT NOT NULL, service_id TEXT NOT NULL,
      slot TEXT NOT NULL, price TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY, agreement_id TEXT NOT NULL UNIQUE, member TEXT NOT NULL, service_id TEXT NOT NULL,
      ticket TEXT NOT NULL, report TEXT, salt TEXT, signature TEXT);
  `);

  const currentOffer = (serviceId: string) => {
    const row = db.query<{ offer_id: string }, [string]>(
      "SELECT offer_id FROM offers WHERE service_id = ? ORDER BY rowid DESC LIMIT 1").get(serviceId);
    return row && BigInt(row.offer_id);
  };
  const serviceOfOffer = (offerId: bigint) => {
    const row = db.query<{ service_id: string }, [string]>("SELECT service_id FROM offers WHERE offer_id = ?").get(offerId.toString());
    return services.find((s) => s.serviceId === row?.service_id);
  };
  async function publishOffer(s: LabService) {
    const { offerId } = await send(() => actions.createOffer({
      ...s.offer, uncommitBy: BigInt(now() + DAY - 3600), closesAt: BigInt(now() + DAY), bookBy: BigInt(now() + 3 * DAY), serviceRef: newSalt(),
    }));
    db.query("INSERT OR REPLACE INTO offers VALUES (?, ?, ?)").run(offerId.toString(), s.serviceId, now());
    return offerId;
  }
  // Keep a usable offer across restarts. A new local chain, or a failed group, needs a new one.
  for (const s of services) {
    const saved = currentOffer(s.serviceId);
    const offer = saved ? await reads.offer(saved) : undefined;
    const usable = offer && isAddressEqual(offer.provider, account.address)
      && (offer.status === "Active" || (offer.status === "Open" && offer.input.closesAt > BigInt(now())));
    if (!usable) await publishOffer(s);
  }

  /** Seats held by bookings and by live quotes, not counting this commitment's own quotes. */
  const seatsTaken = (serviceId: string, slot: string, exceptCommitment = "") => db.query<{ n: number }, [string, string, string, number]>(`
    SELECT COUNT(DISTINCT q.commitment_id) AS n FROM quotes q LEFT JOIN bookings b ON b.agreement_id = q.agreement_id
    WHERE q.service_id = ? AND q.slot = ? AND q.commitment_id != ? AND (b.id IS NOT NULL OR q.expires_at > ?)
  `).get(serviceId, slot, exceptCommitment, now())!.n;

  async function authenticate(call: Call) {
    try {
      const { member, nonce } = await verifyAgentRequest(domain, call.auth, toolRequest(account.address, call.tool, call.args), now());
      db.query("DELETE FROM nonces WHERE seen_at < ?").run(now() - 600);
      if (db.query("INSERT OR IGNORE INTO nonces VALUES (?, ?)").run(nonce, now()).changes === 0) throw new Error("request replayed");
      return member;
    } catch (error) {
      return refuse(401, error instanceof Error ? error.message : "unauthorized");
    }
  }

  const json = (c: Context, value: unknown) => c.body(toJson(value), 200, { "content-type": "application/json" });
  /** What a caller may know about an error. */
  const explain = (error: unknown): { status: 400 | 401 | 403 | 404 | 409 | 413 | 500; message: string } => {
    if (error instanceof HTTPException) return { status: error.status as 400, message: error.message };
    if (error instanceof BaseError) {
      const revert = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
      return revert ? { status: 409, message: `contract refused: ${revert.data?.errorName ?? "reverted"}` } : { status: 500, message: "chain is not reachable" };
    }
    if (error instanceof ZodError || error instanceof SyntaxError) return { status: 400, message: "invalid request" };
    console.error(error);
    return { status: 500, message: "internal error" };
  };
  const guarded = () => {
    const app = new Hono();
    app.use(bodyLimit({ maxSize: 20_000 }));
    app.onError((error, c) => {
      const { status, message } = explain(error);
      return c.json({ error: message }, status);
    });
    return app;
  };

  const describe = (s: LabService, member: boolean) => ({
    serviceId: s.serviceId, title: s.title, items: s.items, standardPrice: s.standardPrice,
    evidence: s.evidence, cancellation: s.cancellation,
    slots: s.slots.filter((slot) => member || !slot.membersOnly).map((slot) => ({
      id: slot.id, startsAt: slot.startsAt,
      available: slot.startsAt > now() && seatsTaken(s.serviceId, slot.id) < slot.capacity,
    })),
  });

  /** For anyone: standard prices only. */
  const getCatalog = async () => ({
    provider: account.address, name: config.name, services: services.map((s) => describe(s, false)),
  });

  /**
   * "I belong to the treasury, what can I use?" Always returns the full list, so the question
   * itself says nothing about the member's health.
   */
  const getBenefits = async (call: Call) => {
    const member = await authenticate(call);
    const { available, reserved } = await reads.balances(member);
    if (available + reserved === 0n) return refuse(403, "only for treasury members");
    return {
      provider: account.address, name: config.name,
      services: services.map((s) => ({ ...describe(s, true), offerId: currentOffer(s.serviceId)! })),
    };
  };

  const requestQuote = async (call: Call) => {
    const member = await authenticate(call);
    const request = QuoteRequest.parse(JSON.parse(call.args));

    const commitment = await reads.commitment(request.commitmentId);
    if (!isAddressEqual(commitment.member, member)) return refuse(403, "not your commitment");
    if (commitment.status !== "Reserved") return refuse(409, "commitment is not active");
    const service = serviceOfOffer(commitment.offerId) ?? refuse(404, "not one of our offers");
    const offer = await reads.offer(commitment.offerId);
    if (offer.status !== "Active") return refuse(409, "group price is not fixed yet");
    if (offer.input.bookBy < BigInt(now())) return refuse(409, "booking deadline passed");

    // No await from here to the INSERT, so two requests cannot take the same last seat.
    const slot = service.slots.find((s) => s.id === request.slot) ?? refuse(404, "unknown slot");
    const key = request.commitmentId.toString();
    if (slot.startsAt <= now() || seatsTaken(service.serviceId, slot.id, key) >= slot.capacity) return refuse(409, "slot not available");

    const floor = service.floorPrice < offer.groupPrice ? service.floorPrice : offer.groupPrice;
    const saved = db.query<{ ask: string; counters: number }, [string]>("SELECT ask, counters FROM negotiations WHERE commitment_id = ?").get(key);
    const state = saved ? { ask: BigInt(saved.ask), counters: saved.counters } : { ask: offer.groupPrice, counters: 0 };
    const answer = respond(state, request.targetPrice ?? state.ask, floor);
    if (!answer.accept) {
      db.query("INSERT OR REPLACE INTO negotiations VALUES (?, ?, ?)").run(key, answer.ask.toString(), answer.counters);
      return { kind: "counter", price: answer.ask };
    }

    const agreementId = newAgreementId();
    const readable = toJson({
      agreementId, serviceId: service.serviceId, title: service.title, items: service.items,
      slot: slot.id, startsAt: slot.startsAt, evidence: service.evidence, cancellation: service.cancellation,
    } satisfies ReadableTerms);
    const salt = newSalt();
    const terms: Terms = {
      agreementId, member, provider: account.address, commitmentId: request.commitmentId, price: answer.price, feeBps: FEE_BPS,
      quoteExpiry: BigInt(now() + QUOTE_TTL), cancelBy: BigInt(slot.startsAt - 3600), deliverBy: BigInt(slot.startsAt + 2 * DAY),
      reviewWindow: config.reviewWindow ?? DAY, termsCommitment: saltedCommitment(salt, digestOf(readable)),
    };
    db.query("INSERT INTO quotes VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      agreementId, key, member, service.serviceId, slot.id, answer.price.toString(), now() + QUOTE_TTL);
    return { kind: "terms", terms, signature: await actions.signTerms(terms), readable, salt };
  };

  const book = async (call: Call) => {
    const member = await authenticate(call);
    const { agreementId } = BookingRequest.parse(JSON.parse(call.args));
    const quote = db.query<QuoteRow, [string]>("SELECT * FROM quotes WHERE agreement_id = ?").get(agreementId);
    if (!quote || !isAddressEqual(quote.member, member)) return refuse(404, "unknown agreement");
    const find = () => db.query<BookingRow, [string]>("SELECT * FROM bookings WHERE agreement_id = ?").get(agreementId);
    if (!find()) {
      const agreement = await reads.agreement(agreementId);
      if (agreement.status !== "Funded" || agreement.price !== BigInt(quote.price)) return refuse(409, "agreement is not funded on chain");
      db.query("INSERT OR IGNORE INTO bookings (id, agreement_id, member, service_id, ticket) VALUES (?, ?, ?, ?, ?)").run(
        crypto.randomUUID(), agreementId, member, quote.service_id, `LAB-${newSalt().slice(2, 10).toUpperCase()}`);
    }
    const booking = find()!;
    return { bookingId: booking.id, ticket: booking.ticket };
  };

  const bookingById = (id: string) =>
    db.query<BookingRow, [string]>("SELECT * FROM bookings WHERE id = ?").get(id) ?? refuse(404, "unknown booking");

  const getReport = async (call: Call) => {
    const member = await authenticate(call);
    const booking = bookingById(ReportRequest.parse(JSON.parse(call.args)).bookingId);
    if (!isAddressEqual(booking.member, member)) return refuse(404, "unknown booking");
    if (!booking.report) return refuse(409, "report is not ready");
    return { report: booking.report, salt: booking.salt, signature: booking.signature };
  };

  // --- What other agents see: an MCP server ---

  const SIGNED = `Needs a request signed by the member's agent in _meta["${AUTH_META}"].`;
  const none = z.strictObject({});
  const tools: Record<string, { description: string; input: z.ZodType; run: (call: Call) => Promise<unknown> }> = {
    get_catalog: { description: "Standard prices, for anyone.", input: none, run: getCatalog },
    get_benefits: { description: `What a treasury member can use, with the group offer of each service. ${SIGNED}`, input: none, run: getBenefits },
    request_quote: { description: `Bargain for a price. Answers with a counter-offer or with signed terms. ${SIGNED}`, input: QuoteRequest, run: requestQuote },
    book: { description: `Book after the agreement is funded on chain. ${SIGNED}`, input: BookingRequest, run: book },
    get_report: { description: `The signed report, for the member who booked. ${SIGNED}`, input: ReportRequest, run: getReport },
  };

  function mcpServer() {
    // The low-level server keeps the arguments exactly as sent, which the signature check needs.
    const server = new Server({ name: "lab-agent", version: "0.1.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: Object.entries(tools).map(([name, tool]) => ({
        name, description: tool.description, inputSchema: z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" }) as { type: "object" },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      try {
        const tool = Object.hasOwn(tools, params.name) ? tools[params.name]! : refuse(404, "unknown tool");
        const auth = params._meta?.[AUTH_META];
        const result = await tool.run({ tool: params.name, args: JSON.stringify(params.arguments ?? {}), auth: typeof auth === "string" ? auth : undefined });
        return { content: [{ type: "text", text: toJson(result) }] };
      } catch (error) {
        const { status, message } = explain(error);
        return { isError: true, content: [{ type: "text", text: toJson({ status, error: message }) }] };
      }
    });
    return server;
  }

  const app = guarded();
  // Stateless: every request stands alone and proves itself, so there is no session to steal.
  app.post("/mcp", async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await mcpServer().connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  app.all("/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  // Demo controls are a separate app so they can listen on loopback only.
  const demo = guarded();
  const uiOrigins = config.uiOrigins ?? [];
  demo.use(async (c, next) => {
    if (!isLocalRequest(c.req.url, c.req.header("origin"), uiOrigins)) return refuse(403, "not allowed");
    await next();
  });
  demo.use(cors({ origin: uiOrigins }));

  const serviceById = (id: string) => services.find((s) => s.serviceId === id) ?? refuse(404, "unknown service");
  demo.post("/demo/offers/:serviceId/close", async (c) => {
    const offerId = currentOffer(serviceById(c.req.param("serviceId")).serviceId)!;
    await send(() => actions.closeOffer(offerId));
    const { status, count, groupPrice } = await reads.offer(offerId);
    return json(c, { offerId, status, count, groupPrice });
  });
  /** Starts the next group, for another demo run. */
  demo.post("/demo/offers/:serviceId/new", async (c) =>
    json(c, { offerId: await publishOffer(serviceById(c.req.param("serviceId"))) }));

  demo.get("/demo/bookings", (c) => json(c, db.query("SELECT id, agreement_id AS agreementId, ticket, report IS NOT NULL AS reported FROM bookings").all()));

  demo.post("/demo/bookings/:id/:action", async (c) => {
    const booking = bookingById(c.req.param("id"));
    const action = c.req.param("action");
    if (action === "start") {
      await send(() => actions.start(booking.agreement_id));
      return json(c, { status: "InProgress" });
    }
    if (action !== "complete" && action !== "fail") return refuse(404, "unknown action");
    if ((await reads.agreement(booking.agreement_id)).status !== "InProgress") return refuse(409, "booking is not in progress");

    // Save before sending the transaction, so a retry submits evidence for the same report.
    if (!booking.report) {
      const service = services.find((s) => s.serviceId === booking.service_id)!;
      // "fail" delivers a report with one ordered item missing, which is a delivery problem and not a medical one.
      const items = action === "fail" ? service.items.slice(0, -1) : service.items;
      const report = toJson({
        agreementId: booking.agreement_id, serviceId: service.serviceId, synthetic: true,
        collectedAt: new Date(now() * 1000).toISOString().slice(0, 10),
        results: items.map((item) => ({ item, value: syntheticResults[item]!.value(), unit: syntheticResults[item]!.unit })),
      } satisfies LabReport);
      const signature = await signer.signTypedData(
        reportTypedData(domain, { agreementId: booking.agreement_id, digest: digestOf(report) }));
      db.query("UPDATE bookings SET report = ?, salt = ?, signature = ? WHERE id = ? AND report IS NULL")
        .run(report, newSalt(), signature, booking.id);
    }
    const saved = bookingById(booking.id);
    await send(() => actions.submitEvidence(saved.agreement_id, saltedCommitment(saved.salt!, digestOf(saved.report!))));
    return json(c, { status: "EvidenceSubmitted" });
  });

  return { app, demo, db };
}
