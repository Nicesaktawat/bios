import { Database } from "bun:sqlite";
import {
  chainReads, DISPUTE_REASONS, disputeEvidence, FEE_BPS, getDeployment, isSimulatedCourt, memberIntents, saltedCommitment,
  type SupportedChainId, type TxIntent,
} from "@plc/protocol/chain";
import {
  AgentDelegation, delegationTypedData, digestOf, isLocalRequest, LabReport, QuoteResponse, ReadableTerms, reportTypedData,
  signedBy, TermsMessage, termsTypedData, toJson, zAddress, zBytes32, zHex, zUint, type Delegated, type Service,
} from "@plc/protocol/messages";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { formatUnits, isAddressEqual, type Hex, type LocalAccount, type PublicClient } from "viem";
import { z, ZodError } from "zod";
import { buildPlan, FOLLOW_UP_NOTE, GOALS, MARKERS, parseCsv, type Goal, type HealthRecord } from "./health.ts";
import { negotiate, STYLES, type Style } from "./negotiate.ts";
import { createOutbound, LabError, type Lab } from "./outbound.ts";

export type PersonalAgentConfig = {
  client: PublicClient;
  chainId: SupportedChainId;
  /** The agent's own key. It has no on-chain rights. The member's wallet key never comes here. */
  agent: LocalAccount;
  labs: Lab[];
  dbPath: string;
  /** Browser origins of the member UI. */
  uiOrigins?: string[];
  now?: () => number;
  fetch?: typeof fetch;
};

const MIN_REVIEW_SECONDS = 3600;
const goals = Object.keys(GOALS) as [Goal, ...Goal[]];

const Passport = z.strictObject({
  goal: z.enum(goals), maxPrice: zUint, style: z.enum(Object.keys(STYLES) as [Style, ...Style[]]).default("balanced"), delegation: AgentDelegation, delegationSignature: zHex,
});
const ServiceChoice = z.strictObject({ labId: z.string(), serviceId: z.string() });
const AgreementRequest = z.strictObject({ ...ServiceChoice.shape, slot: z.string().optional() });

type SignedTerms = Extract<z.infer<typeof QuoteResponse>, { kind: "terms" }> & { bid: bigint };
type AgreementRow = {
  id: Hex; lab_id: string; terms: string; signature: Hex; readable: string; booking_id: string | null; ticket: string | null; report_checked: string | null;
};

const refuse = (status: 400 | 403 | 404 | 409 | 502, message: string): never => {
  throw new HTTPException(status, { message });
};
const usd = (amount: bigint) => `${formatUnits(amount, 6)} test USDC`;

export function createPersonalAgent(config: PersonalAgentConfig) {
  const { chainId, agent } = config;
  const reads = chainReads(config.client, chainId);
  const intents = memberIntents(chainId);
  const domain = { chainId, escrow: getDeployment(chainId).escrow };
  const now = config.now ?? (() => Math.floor(Date.now() / 1000));
  const db = new Database(config.dbPath, { create: true, strict: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS passport (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      taken_on TEXT NOT NULL, marker TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL, source TEXT NOT NULL,
      UNIQUE (taken_on, marker, source));
    CREATE TABLE IF NOT EXISTS events (at INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agreements (
      id TEXT PRIMARY KEY, lab_id TEXT NOT NULL, terms TEXT NOT NULL, signature TEXT NOT NULL, readable TEXT NOT NULL,
      booking_id TEXT, ticket TEXT, report_checked TEXT);
    CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, intents TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS disclosures (at INTEGER NOT NULL, recipient TEXT NOT NULL, request TEXT NOT NULL, fields TEXT NOT NULL);
  `);
  const outbound = createOutbound({ db, domain, agent, now, fetch: config.fetch ?? fetch });

  // --- local state ---
  const passport = () => {
    const row = db.query<{ data: string }, []>("SELECT data FROM passport").get() ?? refuse(409, "Create a passport first");
    const p = Passport.parse(JSON.parse(row.data));
    const delegated: Delegated = { delegation: p.delegation, delegationSignature: p.delegationSignature };
    return { ...p, member: p.delegation.member, delegated };
  };
  const records = () => db.query<HealthRecord, []>(
    "SELECT taken_on AS takenOn, marker, value, unit FROM records ORDER BY taken_on").all();
  const saveRecords = db.transaction((rows: HealthRecord[], source: string) => {
    const insert = db.query("INSERT OR REPLACE INTO records VALUES (?, ?, ?, ?, ?)");
    for (const r of rows) insert.run(r.takenOn, r.marker, r.value, r.unit, source);
  });
  const log = (text: string) => { db.query("INSERT INTO events VALUES (?, ?)").run(now(), text); };
  const labById = (id: string) => config.labs.find((l) => l.id === id) ?? refuse(404, "Unknown lab");
  const agreementById = (id: string) => {
    const row = db.query<AgreementRow, [string]>("SELECT * FROM agreements WHERE id = ?").get(zBytes32.parse(id)) ?? refuse(404, "Unknown agreement");
    return { row, lab: labById(row.lab_id), terms: TermsMessage.parse(JSON.parse(row.terms)), readable: ReadableTerms.parse(JSON.parse(row.readable)) };
  };

  type Offer = Awaited<ReturnType<typeof reads.offer>>;
  const treasuryBalance = async (member: Hex) => {
    const { available, reserved } = await reads.balances(member);
    return available + reserved;
  };

  async function findService(labId: string, serviceId: string) {
    const lab = labById(labId);
    const benefits = await outbound.benefits(lab, passport().delegated);
    if (!isAddressEqual(benefits.provider, lab.provider)) return refuse(502, "Lab answered with the wrong provider address");
    const service = benefits.services.find((s) => s.serviceId === serviceId) ?? refuse(404, "Unknown service");
    const offer = await reads.offer(service.offerId);
    if (offer.status === "None" || !isAddressEqual(offer.provider, lab.provider)) return refuse(502, "Offer does not belong to this lab");
    return { lab, service, offer, offerId: service.offerId };
  }

  /** The most a member can end up paying: the tier price at the smallest group that activates. */
  const worstPrice = (offer: Offer) => offer.status === "Active" ? offer.groupPrice
    : offer.input.tierPrices[offer.input.tierMinCounts.findLastIndex((n) => offer.input.minCommitments >= n)]!;
  const canJoin = (offer: Offer) =>
    offer.status === "Open" && offer.input.closesAt > BigInt(now()) && offer.count < offer.input.capacity;

  const depositIntents = (amount: bigint): TxIntent[] => [intents.approveDeposit(amount), intents.deposit(amount)];

  /**
   * Price plus 2% for each member the group still needs. A slightly dearer group that fills
   * beats a cheap one that may fail, and agents that never talk to each other end up in the same group.
   */
  const score = (offer: Offer) => {
    const missing = offer.status === "Open" ? Math.max(0, offer.input.minCommitments - offer.count) : 0;
    return { missing, value: worstPrice(offer) * BigInt(100 + 2 * missing) };
  };

  const json = (c: Context, value: unknown) => c.body(toJson(value), 200, { "content-type": "application/json" });
  const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => schema.parse(await c.req.json());

  const app = new Hono();
  app.use(async (c, next) => {
    if (!isLocalRequest(c.req.url, c.req.header("origin"), config.uiOrigins ?? [])) return refuse(403, "Not allowed");
    await next();
  });
  app.use(cors({ origin: config.uiOrigins ?? [] }));
  app.use(bodyLimit({ maxSize: 200_000 }));
  // An assistant cannot sign. What it prepares waits here until the member approves it.
  app.use(async (c, next) => {
    await next();
    if (c.req.header("x-plc-queue") !== "1" || c.res.status !== 200) return;
    const { intents: list } = await c.res.clone().json() as { intents?: TxIntent[] };
    if (list) db.query("INSERT INTO pending (at, intents) VALUES (?, ?)").run(now(), JSON.stringify(list));
  });
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof LabError) return c.json({ error: error.message }, 502);
    if (error instanceof ZodError || error instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
    console.error(error.name); // The message could contain health data.
    return c.json({ error: "Internal error" }, 500);
  });

  /** What the wallet signs to authorize this agent. */
  app.get("/delegation/:member", (c) => {
    const delegation = { member: zAddress.parse(c.req.param("member")), agent: agent.address, expiresAt: BigInt(now() + 7 * 86_400) };
    return json(c, { delegation, typedData: delegationTypedData(domain, delegation) });
  });

  app.post("/passport", async (c) => {
    const p = await body(c, Passport);
    if (!isAddressEqual(p.delegation.agent, agent.address)) return refuse(400, "Delegation is for another agent");
    if (p.delegation.expiresAt <= BigInt(now())) return refuse(400, "Delegation has expired");
    if (!await signedBy(p.delegation.member, delegationTypedData(domain, p.delegation), p.delegationSignature)) {
      return refuse(400, "Delegation is not signed by the member");
    }
    const existing = db.query<{ data: string }, []>("SELECT data FROM passport").get();
    if (existing && !isAddressEqual(Passport.parse(JSON.parse(existing.data)).delegation.member, p.delegation.member)) {
      return refuse(409, "This agent belongs to another member");
    }
    db.query("INSERT OR REPLACE INTO passport VALUES (1, ?)").run(toJson(p));
    if (!existing) log("Passport created");
    return json(c, { member: p.delegation.member, goal: p.goal });
  });

  app.post("/records/csv", async (c) => {
    passport();
    let rows: HealthRecord[];
    try {
      rows = parseCsv(await c.req.text());
    } catch (error) {
      return refuse(400, (error as Error).message);
    }
    saveRecords(rows, "csv");
    log(`Imported ${rows.length} lab results`);
    return json(c, { imported: rows.length });
  });

  app.get("/timeline", (c) => json(c, {
    records: records().map((r) => ({ ...r, label: MARKERS[r.marker]!.label })),
    events: db.query("SELECT at, text FROM events ORDER BY at, rowid").all(),
    note: FOLLOW_UP_NOTE,
  }));

  const plan = () => buildPlan(passport().goal, records(), now());
  app.get("/plan", (c) => json(c, { goal: passport().goal, actions: plan() }));
  app.get("/disclosures", (c) => json(c, db.query<{ fields: string }, []>("SELECT * FROM disclosures ORDER BY rowid").all()
    .map((d) => ({ ...d, fields: JSON.parse(d.fields) }))));

  /** Joining is a deposit to the member's own treasury balance. It unlocks lab benefits. */
  app.post("/membership", async (c) => {
    const { amount } = await body(c, z.strictObject({ amount: zUint }));
    passport();
    if (amount === 0n) return refuse(400, "Choose an amount");
    return json(c, { intents: depositIntents(amount) });
  });

  /** Records what an assistant was shown. An assistant usually runs in the cloud, so this leaves the device too. */
  app.post("/disclosures", async (c) => {
    const d = await body(c, z.strictObject({ request: z.string().max(100), fields: z.array(z.string().max(100)).max(50) }));
    db.query("INSERT INTO disclosures (at, recipient, request, fields) VALUES (?, 'assistant', ?, ?)").run(now(), d.request, JSON.stringify(d.fields));
    return json(c, { ok: true });
  });

  app.get("/pending", (c) => json(c, db.query<{ id: number; at: number; intents: string }, []>("SELECT * FROM pending ORDER BY id").all()
    .map((p) => ({ ...p, intents: JSON.parse(p.intents) }))));
  app.delete("/pending/:id", (c) => {
    db.query("DELETE FROM pending WHERE id = ?").run(Number(c.req.param("id")));
    return json(c, { ok: true });
  });

  /** Asks every lab what treasury members can use, then matches the answers to the plan on this machine. */
  app.get("/offers", async (c) => {
    const { maxPrice, member, delegated } = passport();
    if (await treasuryBalance(member) === 0n) return refuse(409, "Join the treasury first to see member benefits");
    const wanted = new Set<string>(plan().map((a) => a.marker));
    const perLab = await Promise.allSettled(config.labs.map(async (lab) => {
      const benefits = await outbound.benefits(lab, delegated);
      return Promise.all(benefits.services.map(async (service: Service) => {
        const offer = await reads.offer(service.offerId);
        if (offer.status === "None" || !isAddressEqual(offer.provider, lab.provider)) return [];
        const covers = service.items.filter((i) => wanted.has(i));
        const withinBudget = worstPrice(offer) <= maxPrice;
        const { missing, value } = score(offer);
        return [{
          labId: lab.id, labName: benefits.name, service, covers, matchesPlan: covers.length > 0,
          withinBudget, membersMissing: missing, memberPrice: worstPrice(offer), score: value,
          usable: withinBudget && canJoin(offer), committed: await reads.activeCommitment(service.offerId, member) !== 0n,
          offer,
        }];
      }));
    }));
    const offers = perLab.flatMap((r) => r.status === "fulfilled" ? r.value.flat() : []).sort((a, b) =>
      Number(b.usable) - Number(a.usable) || b.covers.length - a.covers.length || (a.score < b.score ? -1 : a.score > b.score ? 1 : 0));
    const best = offers[0];
    return json(c, {
      suggestion: best?.usable && best.matchesPlan ? {
        labId: best.labId, serviceId: best.service.serviceId,
        why: `Covers ${best.covers.length} of ${wanted.size} tests in your plan. Member price ${usd(best.memberPrice)} instead of ${usd(best.service.standardPrice)}. ${best.membersMissing ? `Needs ${best.membersMissing} more members` : "The group is full enough"}`,
      } : null,
      offers,
      unavailableLabs: config.labs.filter((_, i) => perLab[i]!.status === "rejected").map((l) => l.id),
    });
  });

  app.post("/commitments", async (c) => {
    const { labId, serviceId } = await body(c, ServiceChoice);
    const { member, maxPrice } = passport();
    const { offer, offerId } = await findService(labId, serviceId);
    if (!canJoin(offer)) return refuse(409, "This offer is closed or full");
    if (await reads.activeCommitment(offerId, member)) return refuse(409, "You already joined this group");
    if (worstPrice(offer) > maxPrice) return refuse(409, "The group price can be above your limit");

    const reserve = offer.input.tierPrices[0]!;
    const missing = reserve - (await reads.balances(member)).available;
    return json(c, { intents: [...(missing > 0n ? depositIntents(missing) : []), intents.commit(offerId, reserve, offer.input.uncommitBy)] });
  });

  /** Leaves an open group, or gets the reserved money back when the group failed or was never used. */
  app.post("/commitments/release", async (c) => {
    const { offerId } = await body(c, z.strictObject({ offerId: zUint }));
    const commitmentId = await reads.activeCommitment(offerId, passport().member);
    if (commitmentId === 0n) return refuse(404, "You have no money reserved for this offer");
    const offer = await reads.offer(offerId);
    const time = BigInt(now());
    if (offer.status === "Open" && time < offer.input.closesAt) {
      if (time > offer.input.uncommitBy) return refuse(409, "Too late to leave this group. Your money comes back if the group does not fill");
      return json(c, { intents: [intents.uncommit(commitmentId)] });
    }
    // The group never filled and nobody closed it. The member can do both steps without the lab.
    if (offer.status === "Open" && offer.count < offer.input.minCommitments) {
      return json(c, { intents: [intents.closeOffer(offerId), intents.releaseCommitment(commitmentId)] });
    }
    if (offer.status === "Failed" || (offer.status === "Active" && time > offer.input.bookBy)) {
      return json(c, { intents: [intents.releaseCommitment(commitmentId)] });
    }
    return refuse(409, "The money is still reserved for this group");
  });

  app.post("/withdraw", async (c) => {
    const { amount } = await body(c, z.strictObject({ amount: zUint }));
    const { available } = await reads.balances(passport().member);
    if (amount === 0n || amount > available) return refuse(409, `You can withdraw up to ${usd(available)}`);
    return json(c, { intents: [intents.withdraw(amount)] });
  });

  app.get("/balance", async (c) => json(c, await reads.balances(passport().member)));

  app.post("/agreements", async (c) => {
    const request = await body(c, AgreementRequest);
    const { member, maxPrice, style, delegated } = passport();
    const { lab, service, offer, offerId } = await findService(request.labId, request.serviceId);
    if (offer.status !== "Active") return refuse(409, "The group price is not fixed yet");
    const commitmentId = await reads.activeCommitment(offerId, member);
    if (commitmentId === 0n) return refuse(409, "Join the group first");
    const slot = service.slots.find((s) => s.available && (!request.slot || s.id === request.slot)) ?? refuse(409, "No slot available");

    const { deal, rounds } = await negotiate<SignedTerms>(offer.groupPrice, maxPrice, style, async (bid) => {
      const answer = await outbound.quote(lab, delegated, { commitmentId, slot: slot.id, targetPrice: bid });
      return answer.kind === "counter" ? { counter: answer.price } : { deal: { ...answer, bid } };
    }).catch((error) => error instanceof LabError || error instanceof ZodError ? Promise.reject(error) : refuse(409, (error as Error).message));

    // Check everything the lab signed before asking the member to sign.
    const { terms } = deal;
    const readable = ReadableTerms.parse(JSON.parse(deal.readable));
    const time = BigInt(now());
    const problem = !isAddressEqual(terms.provider, lab.provider) ? "wrong provider"
      : !await signedBy(lab.provider, termsTypedData(domain, terms), deal.signature) ? "bad signature"
      : !isAddressEqual(terms.member, member) || terms.commitmentId !== commitmentId ? "wrong member or commitment"
      : terms.price > deal.bid || terms.price > maxPrice ? "price above the agreed price"
      : terms.feeBps !== FEE_BPS ? "wrong platform fee"
      : terms.quoteExpiry <= time || terms.deliverBy <= time ? "already expired"
      : terms.reviewWindow < MIN_REVIEW_SECONDS ? "review window too short"
      : saltedCommitment(deal.salt, digestOf(deal.readable)) !== terms.termsCommitment ? "readable terms do not match"
      : readable.agreementId !== terms.agreementId || readable.serviceId !== service.serviceId || readable.slot !== slot.id
        || service.items.some((i) => !readable.items.includes(i)) ? "different service than ordered"
      : undefined;
    if (problem) return refuse(502, `Rejected the lab's terms: ${problem}`);

    db.query("INSERT INTO agreements (id, lab_id, terms, signature, readable) VALUES (?, ?, ?, ?, ?)").run(
      terms.agreementId, lab.id, toJson(terms), deal.signature, deal.readable);
    return json(c, {
      terms, readable, rounds,
      intents: [intents.open(terms, deal.signature)],
    });
  });

  app.get("/agreements", async (c) => {
    const rows = db.query<AgreementRow, []>("SELECT * FROM agreements ORDER BY rowid").all();
    return json(c, await Promise.all(rows.map(async (row) => {
      const { status } = await reads.agreement(row.id);
      const { price } = TermsMessage.parse(JSON.parse(row.terms));
      const { title, slot } = ReadableTerms.parse(JSON.parse(row.readable));
      return { id: row.id, labId: row.lab_id, title, slot, price, status: status === "None" ? "Proposed" : status, ticket: row.ticket };
    })));
  });

  app.get("/agreements/:id", async (c) => {
    const { row, terms, readable } = agreementById(c.req.param("id"));
    const { status } = await reads.agreement(row.id);
    return json(c, {
      terms, readable, status: status === "None" ? "Proposed" : status, simulatedCourt: isSimulatedCourt(chainId), ticket: row.ticket,
      report: row.report_checked ? JSON.parse(row.report_checked) : null,
    });
  });

  /** Call after the member's `open` transaction is confirmed. */
  app.post("/agreements/:id/book", async (c) => {
    const { row, lab, readable } = agreementById(c.req.param("id"));
    if ((await reads.agreement(row.id)).status === "None") return refuse(409, "The payment is not in escrow yet");
    const booking = await outbound.book(lab, passport().delegated, { agreementId: row.id });
    db.query("UPDATE agreements SET booking_id = ?, ticket = ? WHERE id = ?").run(booking.bookingId, booking.ticket, row.id);
    if (!row.ticket) log(`Booked ${readable.title}`);
    return json(c, { ticket: booking.ticket });
  });

  app.post("/agreements/:id/report", async (c) => {
    const { row, lab, readable } = agreementById(c.req.param("id"));
    if (!row.booking_id) return refuse(409, "Book first");
    const onChain = await reads.agreement(row.id);
    const answer = await outbound.report(lab, passport().delegated, row.booking_id);
    const digest = digestOf(answer.report);
    if (!await signedBy(lab.provider, reportTypedData(domain, { agreementId: row.id, digest }), answer.signature)) {
      return refuse(502, "Report signature is not from this lab");
    }
    if (saltedCommitment(answer.salt, digest) !== onChain.evidenceCommitment) {
      return refuse(502, "Report does not match the evidence on chain");
    }
    const report = LabReport.parse(JSON.parse(answer.report));
    if (report.agreementId !== row.id) return refuse(502, "Report is for another agreement");
    const missing = readable.items.filter((i) => !report.results.some((r) => r.item === i));
    const known = report.results.filter((r) => MARKERS[r.item]?.unit === r.unit);
    saveRecords(known.map((r) => ({ takenOn: report.collectedAt, marker: r.item, value: r.value, unit: r.unit })), row.id);
    const checked = { verified: true, complete: missing.length === 0, missing };
    if (!row.report_checked) log(missing.length ? "Lab report received with ordered items missing" : "Lab report received and verified");
    db.query("UPDATE agreements SET report_checked = ? WHERE id = ?").run(JSON.stringify(checked), row.id);
    return json(c, { ...checked, note: FOLLOW_UP_NOTE });
  });

  const reviewing = async (id: Hex) => {
    const onChain = await reads.agreement(id);
    return onChain.status === "EvidenceSubmitted" ? onChain : refuse(409, "Nothing to review right now");
  };

  app.post("/agreements/:id/accept", async (c) => {
    const { row } = agreementById(c.req.param("id"));
    await reviewing(row.id);
    const checked = row.report_checked ? JSON.parse(row.report_checked) as { complete: boolean } : undefined;
    if (!checked) return refuse(409, "Fetch and check the report first");
    return json(c, {
      warning: checked.complete ? undefined : "The report is missing items you ordered",
      intents: [intents.accept(row.id)],
    });
  });

  app.post("/agreements/:id/dispute", async (c) => {
    const { reason } = await body(c, z.strictObject({ reason: z.enum(DISPUTE_REASONS) }));
    const { row, terms } = agreementById(c.req.param("id"));
    const onChain = await reviewing(row.id);
    if (onChain.reviewEndsAt < BigInt(now())) return refuse(409, "The review time is over");
    const evidence = { agreementId: row.id, reason, deliverBy: terms.deliverBy, evidenceCommitment: onChain.evidenceCommitment };
    return json(c, {
      publicEvidence: JSON.parse(disputeEvidence(evidence)), simulatedCourt: isSimulatedCourt(chainId),
      intents: [intents.dispute(evidence, await reads.disputeFee())],
    });
  });

  /** Full refund: before the cancellation deadline, or when the lab missed the delivery deadline. */
  app.post("/agreements/:id/refund", async (c) => {
    const { row } = agreementById(c.req.param("id"));
    const { status, cancelBy, deliverBy } = await reads.agreement(row.id);
    const time = BigInt(now());
    if (status === "Funded" && time <= cancelBy) return json(c, { intents: [intents.cancel(row.id)] });
    if ((status === "Funded" || status === "InProgress") && time > deliverBy) return json(c, { intents: [intents.refundExpired(row.id)] });
    return refuse(409, "No refund is possible right now");
  });

  return { app, db };
}
