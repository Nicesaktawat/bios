// `bun run chain:local`: Anvil plus contracts and test money on http://127.0.0.1:8545. Ctrl-C stops it.
import { mkdirSync } from "node:fs";
import { createWalletClient, http, parseUnits, publicActions } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { mockUSDCAbi } from "../abi/index.ts";
import { getDeployment } from "../deployments.ts";
import { syncDeployment } from "./sync-deployment.ts";

// Anvil's public test accounts. Never use them on a real network.
const mnemonic = "test test test test test test test test test test test junk";
const account = (addressIndex: number) => mnemonicToAccount(mnemonic, { addressIndex });
export const localAccounts = {
  deployer: account(0), // also the mock judge
  lab: account(1),
  members: [2, 3, 4, 5, 6].map(account),
  platform: account(9),
};

const env = { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` };

export async function startLocalChain(port = 8545) {
  const rpcUrl = `http://127.0.0.1:${port}`;
  const free = await fetch(rpcUrl).then(() => false, () => true);
  if (!free) throw new Error(`Port ${port} is already in use. Is another local chain running?`);

  mkdirSync(new URL("../../../../../contracts/deployments", import.meta.url), { recursive: true }); // missing on a fresh clone
  const anvil = Bun.spawn(["anvil", "--port", String(port), "--silent"], { env, stdout: "ignore", stderr: "inherit" });
  try {
    const client = createWalletClient({ account: localAccounts.deployer, chain: foundry, transport: http(rpcUrl) }).extend(publicActions);
    for (let i = 0; ; i++) {
      if (await client.getChainId().catch(() => 0)) break;
      if (i > 100 || anvil.exitCode !== null) throw new Error("Anvil did not start");
      await Bun.sleep(50);
    }
    const key = `0x${Buffer.from(localAccounts.deployer.getHdKey().privateKey!).toString("hex")}`;
    const deploy = Bun.spawn(
      ["forge", "script", "script/Deploy.s.sol", "--rpc-url", rpcUrl, "--broadcast", "--private-key", key],
      {
        cwd: new URL("../../../../../contracts", import.meta.url).pathname,
        env: { ...env, PLATFORM_ADDRESS: localAccounts.platform.address },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err] = await Promise.all([new Response(deploy.stdout).text(), new Response(deploy.stderr).text()]);
    if ((await deploy.exited) !== 0) throw new Error(`Deploy failed\n${out}\n${err}`);

    // A fresh Anvil always gives the same addresses, so deployments.json stays unchanged unless Deploy.s.sol changes.
    const written = await syncDeployment(foundry.id);
    const known = getDeployment(foundry.id);
    if (written.escrow !== known.escrow) throw new Error("Local addresses changed. deployments.json is updated: run again.");

    for (const member of localAccounts.members) {
      const hash = await client.writeContract({ address: known.usdc, abi: mockUSDCAbi, functionName: "mint", args: [member.address, parseUnits("100", 6)] });
      await client.waitForTransactionReceipt({ hash });
    }
    return { rpcUrl, deployment: known, stop: () => anvil.kill() };
  } catch (e) {
    anvil.kill();
    throw e;
  }
}

if (import.meta.main) {
  const chain = await startLocalChain();
  console.log(`Local chain ready at ${chain.rpcUrl} (disputes here are simulated)`);
  console.table({ ...chain.deployment, lab: localAccounts.lab.address, member: localAccounts.members[0]!.address });
  process.on("SIGINT", () => { chain.stop(); process.exit(0); });
  await new Promise(() => {});
}
