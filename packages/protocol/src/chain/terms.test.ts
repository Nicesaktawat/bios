import { expect, test } from "bun:test";
import { hashTypedData, recoverTypedDataAddress, type Address, type Hex } from "viem";
import vector from "./fixtures/terms-vector.json";
import { termsDomain, termsTypes, type Terms } from "./terms.ts";

test("terms vector matches digest and signer", async () => {
  const t = vector.terms;
  const message = {
    ...t,
    commitmentId: BigInt(t.commitmentId),
    price: BigInt(t.price),
    quoteExpiry: BigInt(t.quoteExpiry),
    cancelBy: BigInt(t.cancelBy),
    deliverBy: BigInt(t.deliverBy),
  } as Terms;
  const domain = termsDomain(vector.domain.chainId, vector.domain.verifyingContract as Address);
  const typed = { domain, types: termsTypes, primaryType: "Terms", message } as const;
  expect(hashTypedData(typed)).toBe(vector.digest as Hex);
  expect(await recoverTypedDataAddress({ ...typed, signature: vector.signature as Hex })).toBe(t.provider as Address);
});
