// Lets `bun test` and gstack-checks run the Solidity suites. The live Kleros fork test needs a network: `bun run test:fork`.
import { expect, test } from "bun:test";
import { contractNames } from "./script/contract-names.ts";

test("forge suites pass", () => {
  const run = Bun.spawnSync(["bun", "run", "test"], { cwd: import.meta.dir });
  const output = run.stdout.toString() + run.stderr.toString();
  if (run.exitCode !== 0) console.error(output);
  expect(run.exitCode).toBe(0);
  expect(output).toMatch(/[1-9]\d* tests passed, 0 failed/);
}, 120_000);

test("exported ABIs match the contracts", async () => {
  for (const name of contractNames) {
    const artifact = await Bun.file(new URL(`./out/${name}.sol/${name}.json`, import.meta.url)).json();
    const exported = await import(`../packages/protocol/src/chain/abi/${name}.ts`);
    expect(Object.values(exported)[0]).toEqual(artifact.abi);
  }
});
