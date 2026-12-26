// Regenerates src/chain/fixtures/terms-vector.json. The key is Anvil's public test key #1. Never use it elsewhere.
import { getAddress, hashTypedData, pad } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { termsDomain, termsTypes, type Terms } from "../src/chain/terms.ts";

const providerKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const provider = privateKeyToAccount(providerKey);
const domain = termsDomain(31337, getAddress("0xe5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0"));
const terms: Terms = {
  agreementId: pad("0xa1", { size: 32 }),
  member: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  provider: provider.address,
  commitmentId: 1n,
  price: 1_300000n,
  feeBps: 500,
  quoteExpiry: 1_900_000_000n,
  cancelBy: 1_900_003_600n,
  deliverBy: 1_900_007_200n,
  reviewWindow: 3600,
  termsCommitment: pad("0xc0", { size: 32 }),
};
const typed = { domain, types: termsTypes, primaryType: "Terms", message: terms } as const;
const vector = {
  note: "Numbers in terms are decimal strings. providerKey is Anvil's public test key #1.",
  domain,
  terms,
  providerKey,
  digest: hashTypedData(typed),
  signature: await provider.signTypedData(typed),
};
await Bun.write(
  new URL("../src/chain/fixtures/terms-vector.json", import.meta.url),
  JSON.stringify(vector, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n",
);
