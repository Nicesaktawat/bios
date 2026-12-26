// Copies the addresses forge just deployed into deployments.json, with the block to start reading events from.
export async function syncDeployment(chainId: number) {
  const contracts = new URL("../../../../../contracts/", import.meta.url);
  const addresses = await Bun.file(new URL(`deployments/${chainId}.json`, contracts)).json();
  // The receipt has the real L2 block. Inside a contract, Arbitrum's block.number is the L1 block.
  const run = await Bun.file(new URL(`broadcast/Deploy.s.sol/${chainId}/run-latest.json`, contracts)).json();
  const deployBlock = Math.min(...run.receipts.map((r: { blockNumber: string }) => Number(r.blockNumber)));

  const file = Bun.file(new URL("../deployments.json", import.meta.url));
  const all = (await file.exists()) ? await file.json() : {};
  all[chainId] = { ...addresses, deployBlock };
  const next = JSON.stringify(all, null, 2) + "\n";
  if (!(await file.exists()) || (await file.text()) !== next) await Bun.write(file, next);
  return all[chainId];
}

if (import.meta.main) console.log(await syncDeployment(Number(process.argv[2] ?? 421614)));
