// `bun run agents:local`: local chain, three labs and the agents of members A, B and C, each in its own process.
import { localAccounts, startLocalChain } from "@plc/protocol/chain/local";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http, parseEther, toHex } from "viem";

const root = new URL("../..", import.meta.url).pathname;
const chain = await startLocalChain();
const rpc = createPublicClient({ transport: http(chain.rpcUrl) });
const children: Bun.Subprocess[] = [];
const run = (file: string, env: Record<string, string>) => {
  const child = Bun.spawn(["bun", file], {
    cwd: root, stdout: "inherit", stderr: "inherit",
    env: { PATH: process.env.PATH!, HOME: process.env.HOME!, CHAIN_ID: "31337", RPC_URL: chain.rpcUrl, DB_PATH: ":memory:", ...env },
  });
  children.push(child);
};
const stop = () => { for (const c of children) c.kill(); chain.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const waitFor = async (url: string) => {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then(() => true, () => false)) return;
    await Bun.sleep(100);
  }
  throw new Error(`${url} did not start`);
};

const labs = [];
for (const n of [1, 2, 3]) {
  const LAB_KEY = generatePrivateKey();
  const provider = privateKeyToAccount(LAB_KEY).address;
  await rpc.request({ method: "anvil_setBalance", params: [provider, toHex(parseEther("10"))] } as never);
  const url = `http://127.0.0.1:${4000 + n}`;
  run("apps/lab-agent/src/main.ts", { LAB_KEY, LAB_ID: `lab-${n}`, PORT: String(4000 + n), DEMO_PORT: String(4010 + n) });
  await waitFor(`${url}/catalog`); // in order, so Lab 1 always has offer 1
  labs.push({ id: `lab-${n}`, url, provider });
}
for (const n of [1, 2, 3]) {
  run("apps/personal-agent/src/main.ts", { LABS: JSON.stringify(labs), PORT: String(4100 + n) });
  await waitFor(`http://127.0.0.1:${4100 + n}/timeline`);
}
console.log(`Ready. Members A, B, C are ${localAccounts.members.slice(0, 3).map((m) => m.address).join(", ")}. Now run: bun run agents:demo`);
