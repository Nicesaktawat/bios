import { Database } from "bun:sqlite";
import {
  chainReads, FEE_BPS, getDeployment, labActions, newAgreementId, newSalt, saltedCommitment, type Signer, type SupportedChainId, type Terms,
} from "@plc/protocol/chain";
import {
  AUTH_HEADER, BookingRequest, digestOf, isLocalRequest, QuoteRequest, reportTypedData, toJson, verifyAgentRequest,
  type LabReport, type ReadableTerms,
} from "@plc/protocol/messages";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { BaseError, ContractFunctionRevertedError, isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { ZodError } from "zod";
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

  async function authenticate(c: Context, body: string) {
    try {
      const { member, nonce } = await verifyAgentRequest(domain, c.req.header(AUTH_HEADER), {
        provider: account.address, method: c.req.method, path: c.req.path, body,
      }, now());
      db.query("DELETE FROM nonces WHERE seen_at < ?").run(now() - 600);
      if (db.query("INSERT OR IGNORE INTO nonces VALUES (?, ?)").run(nonce, now()).changes === 0) throw new Error("request replayed");
      return member;
    } catch (error) {
      return refuse(401, error instanceof Error ? error.message : "unauthorized");
    }
  }

  const json = (c: Context, value: unknown) => c.body(toJson(value), 200, { "content-type": "application/json" });
  const guarded = () => {
    const app = new Hono();
    app.use(bodyLimit({ maxSize: 20_000 }));
    app.onError((error, c) => {
      if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
      if (error instanceof BaseError) {
        const revert = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
        return revert ? c.json({ error: `contract refused: ${revert.data?.errorName ?? "reverted"}` }, 409) : c.json({ error: "chain is not reachable" }, 500);
      }
      if (error instanceof ZodError || error instanceof SyntaxError) return c.json({ error: "invalid request" }, 400);
      console.error(error);
      return c.json({ error: "internal error" }, 500);
    });
    return app;
  };

  const app = guarded();

  const describe = (s: LabService, member: boolean) => ({
    serviceId: s.serviceId, title: s.title, items: s.items, standardPrice: s.standardPrice,
    evidence: s.evidence, cancellation: s.cancellation,
    slots: s.slots.filter((slot) => member || !slot.membersOnly).map((slot) => ({
      id: slot.id, startsAt: slot.startsAt,
      available: slot.startsAt > now() && seatsTaken(s.serviceId, slot.id) < slot.capacity,
    })),
  });

  /** For anyone: standard prices only. */
  app.get("/catalog", (c) => json(c, {
    provider: account.address, name: config.name, services: services.map((s) => describe(s, false)),
  }));

  /**
   * "I belong to the treasury, what can I use?" Always returns the full list, so the question
   * itself says nothing about the member's health.
   */
  app.get("/benefits", async (c) => {
    const member = await authenticate(c, "");
    const { available, reserved } = await reads.balances(member);
    if (available + reserved === 0n) return refuse(403, "only for treasury members");
    return json(c, {
      provider: account.address, name: config.name,
      services: services.map((s) => ({ ...describe(s, true), offerId: currentOffer(s.serviceId)! })),
    });
  });

  app.post("/quotes", async (c) => {
    const body = await c.req.text();
    const member = await authenticate(c, body);
    const request = QuoteRequest.parse(JSON.parse(body));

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
      return json(c, { kind: "counter", price: answer.ask });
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
    return json(c, { kind: "terms", terms, signature: await actions.signTerms(terms), readable, salt });
  });

  app.post("/bookings", async (c) => {
    const body = await c.req.text();
    const member = await authenticate(c, body);
    const { agreementId } = BookingRequest.parse(JSON.parse(body));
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
    return json(c, { bookingId: booking.id, ticket: booking.ticket });
  });

  const bookingById = (id: string) =>
    db.query<BookingRow, [string]>("SELECT * FROM bookings WHERE id = ?").get(id) ?? refuse(404, "unknown booking");

  app.get("/bookings/:id/report", async (c) => {
    const member = await authenticate(c, "");
    const booking = bookingById(c.req.param("id"));
    if (!isAddressEqual(booking.member, member)) return refuse(404, "unknown booking");
    if (!booking.report) return refuse(409, "report is not ready");
    return json(c, { report: booking.report, salt: booking.salt, signature: booking.signature });
  });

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
