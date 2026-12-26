// REST API between the web app and the escrow. It holds no keys and no database: it reads the chain and prepares
// transactions that the member signs in their own wallet. It never needs ticket details, reports or health data.
import {
  chainReads, createChainClient, DISPUTE_REASONS, disputeEvidence, getDeployment, isSimulatedCourt, longevityTreasuryAbi, memberIntents, readEvents, serviceEscrowAbi,
  type SupportedChainId, type TxIntent,
} from "@plc/protocol/chain";
import { isSignedByLab, SignedTerms, zBytes32 } from "@plc/trust";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { BaseError, decodeErrorResult, getAddress, isAddress, type Address, type Hex } from "viem";
import { z, ZodError } from "zod";

const MAX_RANGE = 10_000n;
const MIN_REVIEW_SECONDS = 3600;
const abi = [...serviceEscrowAbi, ...longevityTreasuryAbi] as const;

const Action = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("accept") }),
  z.strictObject({ action: z.literal("cancel") }),
  z.strictObject({ action: z.literal("refund") }),
  z.strictObject({ action: z.literal("dispute"), reason: z.enum(DISPUTE_REASONS) }),
]);
type ActionName = z.infer<typeof Action>["action"];

const refuse = (status: 400 | 404 | 409, message: string): never => { throw new HTTPException(status, { message }); };
const revertData = (error: unknown) => error instanceof BaseError
  ? (error.walk((e) => typeof (e as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data : undefined;

export function createTrustApi({ chainId, rpcUrl, now = () => Math.floor(Date.now() / 1000) }: { chainId: SupportedChainId; rpcUrl?: string; now?: () => number }) {
  const client = createChainClient(chainId, rpcUrl);
  const deployment = getDeployment(chainId);
  const reads = chainReads(client, chainId);
  const intents = memberIntents(chainId);
  const simulatedCourt = isSimulatedCourt(chainId);

  const json = (c: Context, value: unknown) =>
    c.body(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v)), 200, { "content-type": "application/json" });

  /** Tries the transaction first, so the member never pays gas for one that must fail. */
  async function checked(member: Address, intent: TxIntent) {
    try {
      await client.call({ account: member, to: intent.to, data: intent.data, value: BigInt(intent.value) });
    } catch (error) {
      const data = revertData(error);
      if (!data || data === "0x") throw error;
      let name = "unknown reason";
      try { name = decodeErrorResult({ abi, data }).errorName; } catch { /* not one of our contracts' errors */ }
      return refuse(409, `The contract would refuse this: ${name}`);
    }
    return intent;
  }

  async function agreement(id: string) {
    const agreementId = zBytes32.parse(id);
    const a = await reads.agreement(agreementId);
    if (a.status === "None") return refuse(404, "No such agreement on chain. It appears after the member pays");
    const time = BigInt(now());
    const actions: ActionName[] = a.status === "EvidenceSubmitted" ? ["accept", ...(time <= a.reviewEndsAt ? ["dispute" as const] : [])]
      : a.status === "Funded" && time <= a.cancelBy ? ["cancel"]
      : (a.status === "Funded" || a.status === "InProgress") && time > a.deliverBy ? ["refund"] : [];
    return { ...a, agreementId, actions };
  }

  // Which bookings and disputes each lab has. Built from public events, and kept in memory.
  const byLab = new Map<Address, Hex[]>();
  const disputed = new Set<Hex>();
  let next = BigInt(deployment.deployBlock);
  let syncing: Promise<void> | undefined;
  const sync = () => syncing ??= (async () => {
    const head = await client.getBlockNumber();
    while (next <= head) {
      const to = head - next >= MAX_RANGE ? next + MAX_RANGE - 1n : head;
      for (const e of await readEvents(client, chainId, next, to)) {
        if (e.eventName === "AgreementOpened") byLab.set(e.args.provider, [...byLab.get(e.args.provider) ?? [], e.args.agreementId]);
        if (e.eventName === "DisputeOpened") disputed.add(e.args.agreementId);
      }
      next = to + 1n;
    }
  })().finally(() => { syncing = undefined; });

  const app = new Hono();
  app.use(cors()); // public chain data and unsigned transactions only
  app.use(bodyLimit({ maxSize: 10_000 }));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof ZodError || error instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
    console.error(error);
    return c.json({ error: "The chain is not reachable" }, 502);
  });

  app.get("/health", async (c) => json(c, { ok: true, chainId, simulatedCourt, escrow: deployment.escrow, block: await client.getBlockNumber() }));

  /** The member accepts a ticket by paying it into escrow. Send only `terms` and `labSignature`, not the details. */
  app.post("/agreements", async (c) => {
    const signed = SignedTerms.parse(await c.req.json());
    if (!await isSignedByLab({ chainId, escrow: deployment.escrow }, signed)) return refuse(400, "The lab's signature does not match these terms");
    if (signed.terms.reviewWindow < MIN_REVIEW_SECONDS) return refuse(400, "The review window is too short");
    return json(c, { agreementId: signed.terms.agreementId, transaction: await checked(signed.terms.member, intents.open(signed.terms, signed.labSignature)) });
  });

  app.get("/agreements/:id", async (c) => {
    const a = await agreement(c.req.param("id"));
    const wentToCourt = a.status === "Disputed" || a.disputeId !== 0n;
    return json(c, {
      agreementId: a.agreementId, status: a.status, member: a.member, lab: a.provider, price: a.price, termsCommitment: a.termsCommitment, evidenceCommitment: a.evidenceCommitment,
      cancelBy: a.cancelBy, deliverBy: a.deliverBy, reviewEndsAt: a.reviewEndsAt, actions: a.actions,
      dispute: wentToCourt ? { id: a.disputeId, simulatedCourt, url: simulatedCourt ? null : `https://v2-testnet.kleros.builders/#/cases/${a.disputeId}/overview` } : null,
    });
  });

  /** Prepares one of the `actions` from GET /agreements/:id. The member signs it. */
  app.post("/agreements/:id/actions", async (c) => {
    const request = Action.parse(await c.req.json());
    const a = await agreement(c.req.param("id"));
    if (!a.actions.includes(request.action)) return refuse(409, `Not possible now. Possible: ${a.actions.join(", ") || "nothing"}`);
    const id = a.agreementId;
    if (request.action === "dispute") {
      const evidence = { agreementId: id, reason: request.reason, deliverBy: a.deliverBy, evidenceCommitment: a.evidenceCommitment };
      const transaction = await checked(a.member, intents.dispute(evidence, await reads.disputeFee()));
      return json(c, { transaction, publicEvidence: JSON.parse(disputeEvidence(evidence)), simulatedCourt });
    }
    const make = { accept: intents.accept, cancel: intents.cancel, refund: intents.refundExpired }[request.action];
    return json(c, { transaction: await checked(a.member, make(id)) });
  });

  /** Plain counts from the chain. Not a rating: a lab could still book with itself. */
  app.get("/labs/:address/record", async (c) => {
    const text = c.req.param("address");
    if (!isAddress(text)) return refuse(400, "Not an address");
    const lab = getAddress(text);
    await sync();
    const ids = byLab.get(lab) ?? [];
    const statuses = await Promise.all(ids.map(async (id) => ({ status: (await reads.agreement(id)).status, court: disputed.has(id) })));
    const count = (test: (s: typeof statuses[number]) => boolean) => statuses.filter(test).length;
    return json(c, {
      lab, bookings: ids.length, paid: count((s) => s.status === "Settled"), disputes: count((s) => s.court), openDisputes: count((s) => s.status === "Disputed"),
      refundedAfterDispute: count((s) => s.court && s.status === "Refunded"), splitAfterDispute: count((s) => s.court && s.status === "SplitSettlement"), simulatedCourt,
    });
  });

  return { app };
}
