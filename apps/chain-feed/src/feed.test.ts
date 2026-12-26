import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SerializedEvent } from "@plc/protocol/chain";
import { journey } from "../../../packages/protocol/src/chain/scripts/journey.ts";
import { localAccounts, startLocalChain } from "../../../packages/protocol/src/chain/scripts/local-chain.ts";
import { createFeed } from "./feed.ts";

let chain: Awaited<ReturnType<typeof startLocalChain>>;
let feed: ReturnType<typeof createFeed>;
let j: ReturnType<typeof journey>;

beforeAll(async () => {
  chain = await startLocalChain(19600 + Math.floor(Math.random() * 1000));
  j = journey({ chainId: 31337, rpcUrl: chain.rpcUrl, lab: localAccounts.lab, members: localAccounts.members, log: () => {} });
}, 60_000);
afterAll(async () => {
  await feed?.stop();
  chain?.stop();
});

/** Reads the stream until `done` says stop. */
async function collect(headers: Record<string, string>, done: (e: SerializedEvent[]) => boolean) {
  const abort = new AbortController();
  const res = await feed.app.request("/events/stream", { headers, signal: abort.signal });
  const got: SerializedEvent[] = [];
  let buffer = "";
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  while (!done(got)) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    buffer += value;
    const parts = buffer.split("\n\n");
    buffer = parts.pop()!;
    for (const p of parts) {
      const data = p.split("\n").find((l) => l.startsWith("data: "));
      if (data) got.push(JSON.parse(data.slice(6)));
    }
  }
  abort.abort();
  await reader.cancel();
  return got;
}
const closed = (n: number) => (e: SerializedEvent[]) => e.filter((x) => x.name === "AgreementClosed").length >= n;

test("backfills old events, streams live ones, and resumes without gaps or repeats", async () => {
  await j.normal(); // happens before the feed starts
  feed = createFeed({ chainId: 31337, rpcUrl: chain.rpcUrl, pollMs: 50 });
  // The refund's Credited event comes last, right after AgreementClosed.
  const reading = collect({}, (e) => closed(2)(e) && e.at(-1)!.name === "Credited");
  const { disputeId } = await j.disputed(); // happens while connected
  await j.simulateRuling(disputeId, 1);
  const got = await reading;

  const all = (await (await feed.app.request("/events")).json()) as SerializedEvent[];
  expect(got).toEqual(all);
  expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
  expect(all.map((e) => e.name)).toContain("DisputeOpened");

  const middle = Math.floor(all.length / 2);
  const resumed = await collect({ "Last-Event-ID": all[middle]!.id }, closed(1));
  expect(resumed).toEqual(all.slice(middle + 1, middle + 1 + resumed.length));

  const health = (await (await feed.app.request("/health")).json()) as { ok: boolean; simulatedCourt: boolean };
  expect(health).toMatchObject({ ok: true, simulatedCourt: true });
}, 30_000);
