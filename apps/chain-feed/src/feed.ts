import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { TESTNET_CHAIN_ID, createChainClient, getDeployment, isSimulatedCourt, readEvents, serializeEvent, type SerializedEvent, type SupportedChainId } from "@plc/protocol/chain";

/** Public RPCs limit how many blocks one log query may cover. */
const MAX_RANGE = 10_000n;

/**
 * Stay this many blocks (about 5 seconds) behind the testnet head. Sent events cannot be taken back, so this waits out
 * short reorgs and RPC nodes that have not indexed the newest block yet. The local chain has neither.
 */
const lagOf = (chainId: SupportedChainId) => (chainId === TESTNET_CHAIN_ID ? 20n : 0n);

/** Event ids are `block-logIndex`. True when `id` comes after `lastId`, or when `lastId` is missing or malformed. */
export function isAfter(id: string, lastId: string | undefined) {
  if (!lastId || !/^\d+-\d+$/.test(lastId)) return true;
  const [block, log] = id.split("-").map(BigInt) as [bigint, bigint];
  const [lastBlock, lastLog] = lastId.split("-").map(BigInt) as [bigint, bigint];
  return block > lastBlock || (block === lastBlock && log > lastLog);
}

/**
 * Public treasury and escrow events, from deployment to now, then live.
 * It only reads the chain, so it cannot receive or leak anything from the agents.
 */
export function createFeed({ chainId, rpcUrl, pollMs = 2000 }: { chainId: SupportedChainId; rpcUrl?: string; pollMs?: number }) {
  const client = createChainClient(chainId, rpcUrl);
  const { deployBlock, ...contracts } = getDeployment(chainId);
  const events: SerializedEvent[] = [];
  const waiting = new Set<() => void>();
  let next = BigInt(deployBlock);
  let stopped = false;
  let lastError: string | null = null;

  async function poll() {
    const head = (await client.getBlockNumber()) - lagOf(chainId);
    while (next <= head && !stopped) {
      const to = head - next >= MAX_RANGE ? next + MAX_RANGE - 1n : head;
      const found = await readEvents(client, chainId, next, to);
      events.push(...found.map((e) => serializeEvent(e, chainId)));
      next = to + 1n;
      if (found.length) wake();
    }
  }
  function wake() {
    for (const resolve of waiting) resolve();
    waiting.clear();
  }

  const running = (async () => {
    while (!stopped) {
      try {
        await poll();
        lastError = null;
      } catch (e) {
        // `next` moves only after a successful read, so a failed poll never skips events.
        lastError = e instanceof Error ? e.message.split("\n")[0]! : String(e);
      }
      await Bun.sleep(pollMs);
    }
  })();

  const app = new Hono();
  app.use(cors());
  app.get("/health", (c) =>
    c.json({ ok: !lastError, chainId, simulatedCourt: isSimulatedCourt(chainId), contracts, events: events.length, nextBlock: next.toString(), lastError }),
  );
  app.get("/events", (c) => c.json(events));
  /**
   * Server-sent events. Browsers resend the last id after a drop. Comparing positions, not looking the id up, keeps this
   * right while a restarted feed is still backfilling. After resetting a local chain, reload the page to start over.
   */
  app.get("/events/stream", (c) =>
    streamSSE(c, async (stream) => {
      const lastId = c.req.header("Last-Event-ID");
      let i = 0;
      while (!stream.aborted && !stopped) {
        while (i < events.length) {
          const e = events[i++]!;
          if (!isAfter(e.id, lastId)) continue;
          await stream.writeSSE({ id: e.id, event: e.name, data: JSON.stringify(e) });
        }
        let resolve!: () => void;
        const changed = new Promise<void>((r) => (resolve = r));
        waiting.add(resolve);
        await Promise.race([changed, Bun.sleep(5_000)]); // under Bun's idle limit
        waiting.delete(resolve);
        if (i >= events.length) await stream.write(": keep-alive\n\n");
      }
    }),
  );

  return {
    app,
    async stop() {
      stopped = true;
      wake();
      await running;
    },
  };
}
