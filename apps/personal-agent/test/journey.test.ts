import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLab } from "@plc/lab-agent";
import { chainReads, chains, createChainClient, getDeployment, LOCAL_CHAIN_ID, memberIntents, mockKlerosAbi, mockUSDCAbi, type TxIntent } from "@plc/protocol/chain";
import { localAccounts, startLocalChain } from "@plc/protocol/chain/local";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AUTH_META, delegationTypedData, signAgentRequest, toJson, toolRequest } from "@plc/protocol/messages";
import { createWalletClient, erc20Abi, http, parseEther, toFunctionSelector, type Account, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { demoLabs } from "../../lab-agent/src/catalog.ts";
import { createPersonalAgent } from "../src/app.ts";
import { createMcp } from "../src/mcp.ts";
import type { Style } from "../src/negotiate.ts";

// Everything here runs against the real contracts on a local Anvil. Only the court and USDC are mocks.
const CHAIN = LOCAL_CHAIN_ID;
const d = getDeployment(CHAIN);
const domain = { chainId: CHAIN, escrow: d.escrow };
const intents = memberIntents(CHAIN);
const choice = { labId: "lab-1", serviceId: "metabolic-basic" };
type Json = any;

let chain: Awaited<ReturnType<typeof startLocalChain>>;
let client: PublicClient;
let reads: ReturnType<typeof chainReads>;
let skew = 0;
const now = () => Math.floor(Date.now() / 1000) + skew;

beforeAll(async () => {
  chain = await startLocalChain(20000 + Math.floor(Math.random() * 1000));
  client = createChainClient(CHAIN, chain.rpcUrl);
  reads = chainReads(client, CHAIN);
}, 60_000);
afterAll(() => chain?.stop());

const rpc = (method: string, params: unknown[]) => client.request({ method, params } as never);
const key = () => privateKeyToAccount(generatePrivateKey());
const wallet = (account: Account) => createWalletClient({ account, chain: chains[CHAIN], transport: http(chain.rpcUrl) });
const mined = async (hash: Hex) => expect((await client.waitForTransactionReceipt({ hash })).status).toBe("success");
const usdcOf = (who: Address) => client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [who] });

async function funded(usdc = 0n) {
  const account = key();
  await rpc("anvil_setBalance", [account.address, `0x${parseEther("1").toString(16)}`]);
  if (usdc) await mined(await wallet(localAccounts.deployer).writeContract({ address: d.usdc, abi: mockUSDCAbi, functionName: "mint", args: [account.address, usdc] }));
  return account;
}
async function sign(who: Account, list: TxIntent[]) {
  for (const i of list) await mined(await wallet(who).sendTransaction({ to: i.to, data: i.data, value: BigInt(i.value) }));
}
async function skip(seconds: number) {
  await rpc("evm_increaseTime", [seconds]);
  await rpc("evm_mine", []);
  skew += seconds;
}
const scripted = async (offerId: bigint, count: number) => {
  const { uncommitBy } = (await reads.offer(offerId)).input;
  for (let i = 0; i < count; i++) {
    await sign(await funded(1_500_000n), [intents.approveDeposit(1_500_000n), intents.deposit(1_500_000n), intents.commit(offerId, 1_500_000n, uncommitBy)]);
  }
};
const rule = async (disputeId: bigint, ruling: bigint) =>
  mined(await wallet(localAccounts.deployer).writeContract({ address: d.kleros, abi: mockKlerosAbi, functionName: "giveRuling", args: [disputeId, ruling] }));

type LabOptions = { floor?: bigint; seats?: number };
async function makeLab(index = 0, options: LabOptions = {}) {
  const account = await funded();
  const { id, name, services } = demoLabs(now())[index]!;
  if (options.floor) services[0]!.floorPrice = options.floor;
  if (options.seats) for (const s of services[0]!.slots) s.capacity = options.seats;
  const lab = await createLab({ name, client, signer: wallet(account), services, dbPath: ":memory:", now });
  const demo = async (path: string) => {
    const res = await lab.demo.request(`http://127.0.0.1${path}`, { method: "POST" });
    return { status: res.status, body: await res.json() as Json };
  };
  const offerId = BigInt(lab.db.query<{ offer_id: string }, []>("SELECT offer_id FROM offers").get()!.offer_id);
  return { app: lab.app, db: lab.db, demoApp: lab.demo, id, account, demo, offerId };
}
type Lab = Awaited<ReturnType<typeof makeLab>>;

/** Any MCP client on the network, talking to a lab. */
async function mcpClient(lab: Lab) {
  const c = new Client({ name: "stranger", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL("http://lab.test/mcp"), {
    fetch: (async (input: URL, init: RequestInit) => lab.app.request(input.pathname, init)) as unknown as typeof fetch,
  }));
  const use = async (name: string, args = {}, auth?: string): Promise<Json> => {
    const res = await c.callTool({ name, arguments: args, _meta: auth ? { [AUTH_META]: auth } : undefined });
    return JSON.parse((res.content as { text: string }[])[0]!.text);
  };
  return { list: () => c.listTools(), use };
}

type MemberOptions = { maxPrice?: bigint; style?: Style; tamper?: (path: string, body: Json) => Json };
async function makeMember(labs: Lab[], options: MemberOptions = {}) {
  const [member, agent] = [await funded(1_500_000n), key()];
  const sent: { url: string; headers: string; body: string }[] = [];
  const personal = createPersonalAgent({
    client, chainId: CHAIN, agent, dbPath: ":memory:", now, uiOrigins: ["http://localhost:5173"],
    labs: labs.map((l) => ({ id: l.id, url: `http://${l.id}.test`, provider: l.account.address })),
    fetch: (async (input: URL, init: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init.headers));
      sent.push({ url: input.href, headers: JSON.stringify(headers), body: String(init.body ?? "") });
      const res = await labs.find((l) => input.hostname === `${l.id}.test`)!.app.request(input.pathname, init);
      const request = init.body ? JSON.parse(String(init.body)) as Json : {};
      if (!options.tamper || request.method !== "tools/call") return res;
      const answer = await res.json() as Json;
      const [content] = answer.result.content;
      if (!answer.result.isError) content.text = toJson(options.tamper(request.params.name, JSON.parse(content.text)));
      return Response.json(answer);
    }) as unknown as typeof fetch,
  });
  const pa = async (method: string, path: string, body?: unknown, headers = {}) => {
    const res = await personal.app.request(`http://127.0.0.1${path}`, {
      method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : toJson(body),
    });
    return { status: res.status, body: await res.json() as Json };
  };
  /** Calls the agent and has the member sign what comes back. */
  const act = async (path: string, body?: unknown) => {
    const res = await pa("POST", path, body);
    if (res.status !== 200) throw new Error(`${path}: ${res.body.error}`);
    await sign(member, res.body.intents);
    return res.body;
  };
  const passport = async () => {
    const { body } = await pa("GET", `/delegation/${member.address}`);
    const delegation = { ...body.delegation, expiresAt: BigInt(body.delegation.expiresAt) };
    const res = await pa("POST", "/passport", {
      goal: "metabolic_health", maxPrice: options.maxPrice ?? 1_500_000n, style: options.style, delegation,
      delegationSignature: await member.signTypedData(delegationTypedData(domain, delegation)),
    });
    expect(res.status).toBe(200);
  };
  return { member, agent, personal, sent, pa, act, passport };
}

async function world(options: LabOptions & MemberOptions = {}) {
  const lab = await makeLab(0, options);
  const m = await makeMember([lab], options);
  const toGroupPrice = async () => {
    await m.passport();
    await m.act("/membership", { amount: 1_500_000n });
    await m.act("/commitments", choice);
    await scripted(lab.offerId, 4);
    expect((await lab.demo("/demo/offers/metabolic-basic/close")).body).toMatchObject({ status: "Active", count: 5, groupPrice: "1300000" });
  };
  const toEvidence = async (action: "complete" | "fail") => {
    await toGroupPrice();
    const agreement = await m.act("/agreements", choice);
    const id = agreement.terms.agreementId as Hex;
    expect((await m.pa("POST", `/agreements/${id}/book`)).body.ticket).toStartWith("LAB-");
    const booking = lab.db.query<{ id: string }, []>("SELECT id FROM bookings").get()!.id;
    expect((await lab.demo(`/demo/bookings/${booking}/start`)).status).toBe(200);
    expect((await lab.demo(`/demo/bookings/${booking}/${action}`)).status).toBe(200);
    return { id, booking, price: BigInt(agreement.terms.price) };
  };
  return { lab, ...m, toGroupPrice, toEvidence };
}
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); }, 30_000);

test("normal journey: group price, negotiation, report, settlement, withdrawal", async () => {
  const platformBefore = await usdcOf(d.platform);
  const { id, price } = await w.toEvidence("complete");
  expect(price).toBe(1_240_000n);
  expect((await w.pa("POST", `/agreements/${id}/accept`)).status).toBe(409); // report not checked yet
  expect((await w.pa("POST", `/agreements/${id}/report`)).body).toMatchObject({ verified: true, complete: true, missing: [] });
  await w.act(`/agreements/${id}/accept`);
  expect((await w.pa("GET", `/agreements/${id}`)).body.status).toBe("Settled");
  expect(await usdcOf(w.lab.account.address)).toBe(1_178_000n);
  expect(await usdcOf(d.platform) - platformBefore).toBe(62_000n);
  expect((await w.pa("GET", "/timeline")).body.records).toHaveLength(2);
  // Still a member with the change that is left.
  expect((await w.pa("GET", "/offers")).body.offers).toHaveLength(1);
  expect((await w.pa("POST", "/withdraw", { amount: 260_001n })).status).toBe(409);
  await w.act("/withdraw", { amount: 260_000n });
  expect(await usdcOf(w.member.address)).toBe(260_000n);
}, 30_000);

test("disputed journey: missing item, fixed public evidence, refund", async () => {
  const { id } = await w.toEvidence("fail");
  expect((await w.pa("POST", `/agreements/${id}/report`)).body).toMatchObject({ complete: false, missing: ["hba1c"] });
  expect((await w.pa("POST", `/agreements/${id}/dispute`, { reason: "my hba1c is 6.4" })).status).toBe(400);
  const { publicEvidence, simulatedCourt } = await w.act(`/agreements/${id}/dispute`, { reason: "incomplete" });
  expect(Object.keys(publicEvidence)).toEqual(["name", "description"]);
  expect(simulatedCourt).toBe(true);
  const { status, disputeId } = await reads.agreement(id);
  expect(status).toBe("Disputed");
  await rule(disputeId, 1n);
  expect(await reads.balances(w.member.address)).toEqual({ available: 1_500_000n, reserved: 0n });
}, 30_000);

test("PRIVACY: lab values and goals never leave the member's machine", async () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...a) => { errors.push(a.join(" ")); };
  const firstBlock = await client.getBlockNumber();
  try {
    await w.passport();
    // Values that cannot appear by accident.
    const csv = "date,marker,value,unit\n2019-03-07,hba1c,6.4173,%\n2019-03-07,glucose_fasting,143.9172,mg/dL\n";
    expect((await w.pa("POST", "/records/csv", csv)).status).toBe(200);
    expect((await w.pa("GET", "/plan")).body.actions).toHaveLength(2);
    expect((await w.pa("GET", "/offers")).status).toBe(409); // not a treasury member yet
    const { id } = await w.toEvidence("fail");
    expect((await w.pa("GET", "/offers")).body.offers[0].matchesPlan).toBe(true);
    await w.pa("POST", `/agreements/${id}/report`);
    await w.act(`/agreements/${id}/dispute`, { reason: "incomplete" });
  } finally {
    console.error = original;
  }
  const calls = w.sent.filter((s) => s.body).map((s) => JSON.parse(s.body)).filter((b) => b.method === "tools/call").map((b) => b.params);
  expect(calls.length).toBeGreaterThan(4);
  const proofs = calls.map((c) => atob(c._meta[AUTH_META]));
  const labDb = w.lab.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    .map(({ name }) => JSON.stringify(w.lab.db.query(`SELECT * FROM ${name}`).all()));
  // Every transaction sent to the chain during the journey, as hex and as text.
  const calldata: string[] = [];
  for (let n = firstBlock + 1n; n <= await client.getBlockNumber(); n++) {
    for (const tx of (await client.getBlock({ blockNumber: n, includeTransactions: true })).transactions) {
      calldata.push(tx.input, Buffer.from(tx.input.slice(2), "hex").toString("latin1"));
    }
  }
  const outside = [toJson(w.sent), ...proofs, ...calldata, ...labDb, ...errors].join("\n");
  expect(outside).toContain("Reason code: incomplete"); // the search does reach the dispute evidence
  for (const secret of ["6.4173", "64173", "143.9172", "1439172", "2019-03-07", "metabolic_health"]) {
    expect(outside).not.toContain(secret);
  }
  const allowed: Record<string, string[]> = {
    get_benefits: [], request_quote: ["commitmentId", "slot", "targetPrice"], book: ["agreementId"], get_report: ["bookingId"],
  };
  for (const c of calls) {
    expect(Object.keys(c.arguments).sort()).toEqual(allowed[c.name]!);
    expect(Object.keys(c._meta)).toEqual([AUTH_META]);
  }
  expect((await w.pa("GET", "/disclosures")).body).toHaveLength(calls.length);
}, 30_000);

test("the agent's own key cannot spend the member's money", async () => {
  await w.toGroupPrice();
  const { body } = await w.pa("POST", "/agreements", choice);
  await rpc("anvil_setBalance", [w.agent.address, "0xde0b6b3a7640000"]);
  await expect(sign(w.agent, body.intents)).rejects.toThrow(toFunctionSelector("OnlyMember()"));
}, 30_000);

test("member ceiling and lab floor hold", async () => {
  // At the group minimum the price is 1.30, so a 1.20 limit is refused before any money is reserved.
  const low = await world({ maxPrice: 1_200_000n });
  await low.passport();
  await low.act("/membership", { amount: 1_500_000n });
  expect((await low.pa("POST", "/commitments", choice)).body.error).toContain("above your limit");
  const stubborn = await world({ floor: 1_300_000n });
  await stubborn.toGroupPrice();
  expect((await stubborn.pa("POST", "/agreements", choice)).body.terms.price).toBe("1300000");
}, 30_000);

test("rejects terms the lab changed after agreeing", async () => {
  let change = (_: Json) => {};
  const t = await world({ tamper: (path, body) => { if (path === "request_quote" && body.kind === "terms") change(body); return body; } });
  await t.toGroupPrice();
  for (const [tamper, reason] of [
    [(b: Json) => { b.terms.price = "1"; }, "bad signature"],
    [(b: Json) => { b.readable = b.readable.replace("hba1c", "nothing"); }, "readable terms do not match"],
  ] as const) {
    change = tamper;
    const res = await t.pa("POST", "/agreements", choice);
    expect(res.status).toBe(502);
    expect(res.body.error).toContain(reason);
  }
}, 30_000);

test("rejects a tampered report", async () => {
  const t = await world({ tamper: (path, body) => {
    if (path === "get_report") body.report = body.report.replace(/"value":[\d.]+/, '"value":1');
    return body;
  } });
  const { id } = await t.toEvidence("complete");
  expect((await t.pa("POST", `/agreements/${id}/report`)).body.error).toContain("signature");
  expect((await t.pa("GET", "/timeline")).body.records).toHaveLength(0);
}, 30_000);

test("lab: only the delegated agent gets the report, and requests cannot be replayed", async () => {
  const { booking } = await w.toEvidence("complete");
  const lab = await mcpClient(w.lab);
  const get = async (auth?: string) => (await lab.use("get_report", { bookingId: booking }, auth)).status ?? 200;
  const proofFor = async (member: ReturnType<typeof key>, agent: ReturnType<typeof key>, signer = agent, tool = "get_report", args: Json = { bookingId: booking }) => {
    const delegation = { member: member.address, agent: agent.address, expiresAt: BigInt(now() + 100) };
    const delegationSignature = await member.signTypedData(delegationTypedData(domain, delegation));
    return signAgentRequest(domain, signer, { delegation, delegationSignature }, toolRequest(w.lab.account.address, tool, toJson(args)), now());
  };
  expect(await get()).toBe(401);
  expect(await get(await proofFor(key(), key()))).toBe(404);
  expect(await get(await proofFor(w.member, w.agent, key()))).toBe(401);
  expect(await get(await proofFor(w.member, w.agent, w.agent, "book"))).toBe(401); // signed for another tool
  expect(await get(await proofFor(w.member, w.agent, w.agent, "get_report", { bookingId: "other" }))).toBe(401); // other arguments
  const good = await proofFor(w.member, w.agent);
  expect(await get(good)).toBe(200);
  expect(await get(good)).toBe(401);
  expect((await w.lab.app.request("/demo/bookings")).status).toBe(404); // demo controls are not on the public app
}, 30_000);

test("local APIs refuse other websites and rebinding hosts", async () => {
  await w.passport();
  expect((await w.pa("GET", "/timeline", undefined, { origin: "https://evil.example" })).status).toBe(403);
  expect((await w.pa("GET", "/timeline", undefined, { origin: "http://localhost:5173" })).status).toBe(200);
  expect((await w.personal.app.request("http://evil.example/timeline")).status).toBe(403);
  const close = (origin: string) => w.lab.demoApp.request("http://127.0.0.1/demo/bookings", { headers: { origin } });
  expect((await close("https://evil.example")).status).toBe(403);
}, 30_000);

test("CSV errors name the row, not the value", async () => {
  await w.passport();
  for (const row of ["2026-01-01,hba1c,6.4x,%", "2026-01-01,unknown,6.4,%", "2026-13-01,hba1c,6.4,%", "2026-01-01,hba1c,6.4,mg/dL"]) {
    const res = await w.pa("POST", "/records/csv", `date,marker,value,unit\n${row}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("row 2");
    expect(res.body.error).not.toContain("6.4");
  }
}, 30_000);

test("no quote before the group price is fixed, and the last seat goes to one member", async () => {
  await w.passport();
  await w.act("/membership", { amount: 1_500_000n });
  await w.act("/commitments", choice);
  expect((await w.pa("POST", "/agreements", choice)).status).toBe(409);
  const close = await w.lab.demo("/demo/offers/metabolic-basic/close");
  expect([close.status, close.body.error]).toEqual([409, "contract refused: CannotCloseYet"]);

  const t = await world({ seats: 1 });
  await t.toGroupPrice();
  expect((await t.pa("POST", "/agreements", { ...choice, slot: "day-1" })).body.readable.slot).toBe("day-1");
  const slots = (await t.pa("GET", "/offers")).body.offers[0].service.slots;
  expect(slots.map((s: Json) => s.available)).toEqual([false, true, true]);
}, 30_000);

test("the lab discount is only for treasury members", async () => {
  await w.passport();
  const lab = await mcpClient(w.lab);
  expect((await lab.list()).tools.map((t) => t.name)).toEqual(["get_catalog", "get_benefits", "request_quote", "book", "get_report"]);
  const catalog = await lab.use("get_catalog");
  expect(JSON.stringify(catalog)).not.toContain("offerId");
  expect(catalog.services[0].slots.map((s: Json) => s.id)).not.toContain("member-day-3");
  expect((await lab.use("get_benefits")).status).toBe(401);
  expect((await w.pa("POST", "/commitments", choice)).body.error).toContain("only for treasury members");
  await w.act("/membership", { amount: 1_500_000n });
  const { offers } = (await w.pa("GET", "/offers")).body;
  expect(offers[0].service.slots.map((s: Json) => s.id)).toContain("member-day-3");
}, 30_000);

test("three agents pick the same lab on their own, act in parallel, and keep separate data", async () => {
  const labs = [await makeLab(0), await makeLab(1), await makeLab(2)];
  await scripted(labs[0]!.offerId, 2);
  const people = [["quick", 111.25], ["balanced", 122.25], ["firm", 133.25]] as const;
  const agents = [];
  for (const [style, glucose] of people) {
    const m = await makeMember(labs, { style, maxPrice: 1_400_000n });
    await m.passport();
    await m.pa("POST", "/records/csv", `date,marker,value,unit\n2026-12-01,glucose_fasting,${glucose},mg/dL`);
    await m.act("/membership", { amount: 1_500_000n });
    const { suggestion } = (await m.pa("GET", "/offers")).body;
    // Lab 2 is cheaper, but Lab 1 already has two members and can really fill.
    expect(suggestion).toMatchObject(choice);
    await m.act("/commitments", { labId: suggestion.labId, serviceId: suggestion.serviceId });
    agents.push({ ...m, glucose });
  }
  expect((await labs[0]!.demo("/demo/offers/metabolic-basic/close")).status).toBe(200);
  const agreements = await Promise.all(agents.map((a) => a.act("/agreements", choice)));
  expect(agreements.map((a) => a.terms.price)).toEqual(["1260000", "1240000", "1180000"]);
  await Promise.all(agents.map((a, i) => a.pa("POST", `/agreements/${agreements[i].terms.agreementId}/book`)));
  // The lab gets three starts at once from one wallet.
  const bookings = labs[0]!.db.query<{ id: string }, []>("SELECT id FROM bookings").all();
  const started = await Promise.all(bookings.map((b) => labs[0]!.demo(`/demo/bookings/${b.id}/start`)));
  expect(started.map((s) => s.status)).toEqual([200, 200, 200]);
  for (const a of agents) {
    expect((await a.pa("GET", "/timeline")).body.records.map((r: Json) => r.value)).toEqual([a.glucose]);
  }
}, 60_000);

test("MCP: an assistant can shop and bargain, but sees no health data and cannot pay", async () => {
  await w.passport();
  await w.pa("POST", "/records/csv", "date,marker,value,unit\n2019-03-07,hba1c,6.4173,%");
  await w.act("/membership", { amount: 1_500_000n });
  const server = createMcp(async (method, path, body) => {
    const res = await w.pa(method, path, body, { "x-plc-queue": "1" });
    if (res.status !== 200) throw new Error(res.body.error);
    return res.body;
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const assistant = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), assistant.connect(b)]);
  const seen: string[] = [];
  const use = async (name: string, args = {}) => {
    const result = await assistant.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    seen.push(text);
    return result.isError ? { error: text } : JSON.parse(text) as Json;
  };
  /** The member approves everything that waits. */
  const approve = async () => {
    for (const p of (await w.pa("GET", "/pending")).body) {
      await sign(w.member, p.intents);
      await w.pa("DELETE", `/pending/${p.id}`);
    }
  };

  const { offers } = await use("find_offers");
  expect(offers[0]).toMatchObject({ ...choice, group: { joined: 0, stillNeeded: 5 } });
  expect((await use("join_group", choice)).toSign).toHaveLength(1);
  expect((await reads.offer(w.lab.offerId)).count).toBe(0); // prepared, not joined
  expect((await use("negotiate", choice)).error).toContain("not fixed yet");
  await approve();
  await scripted(w.lab.offerId, 4);
  await w.lab.demo("/demo/offers/metabolic-basic/close");

  const deal = await use("negotiate", choice);
  expect(deal.rounds).toHaveLength(4);
  expect(deal.agreedPrice).toStartWith("1.24 test USDC (THB 1240");
  expect((await use("status")).bookings[0].status).toBe("Proposed");
  await approve();
  const status = await use("status");
  expect(status.bookings[0].status).toBe("Funded");
  expect(status.waitingForSignature).toEqual([]);

  for (const secret of ["6.4173", "2019-03-07", "metabolic_health", "covers", "matchesPlan", "suggestion", "your plan"]) {
    expect(seen.join("\n")).not.toContain(secret);
  }
  const log = (await w.pa("GET", "/disclosures")).body.filter((x: Json) => x.recipient === "assistant");
  expect(log).toHaveLength(5); // every answer, not the refused call
}, 30_000);

// These two move the clock, so they stay last.
test("a group that never fills: members get their money back without the lab", async () => {
  await w.passport();
  await w.act("/membership", { amount: 1_500_000n });
  await w.act("/commitments", choice);
  await scripted(w.lab.offerId, 2);
  await w.act("/commitments/release", { offerId: w.lab.offerId }); // still early, so leaving is allowed
  await w.act("/commitments", choice);
  await skip(86_400 - 1800);
  expect((await w.pa("POST", "/commitments/release", { offerId: w.lab.offerId })).body.error).toContain("Too late to leave");
  await skip(1801);
  await w.act("/commitments/release", { offerId: w.lab.offerId });
  expect(await reads.balances(w.member.address)).toEqual({ available: 1_500_000n, reserved: 0n });
}, 30_000);

test("a lab that disappears after payment: full refund after the deadline", async () => {
  await w.toGroupPrice();
  const { terms } = await w.act("/agreements", { ...choice, slot: "day-1" });
  await skip(Number(terms.cancelBy) - now() + 1);
  expect((await w.pa("POST", `/agreements/${terms.agreementId}/refund`)).status).toBe(409);
  await skip(Number(terms.deliverBy) - now() + 1);
  await w.act(`/agreements/${terms.agreementId}/refund`);
  expect(await reads.balances(w.member.address)).toEqual({ available: 1_500_000n, reserved: 0n });
}, 30_000);
