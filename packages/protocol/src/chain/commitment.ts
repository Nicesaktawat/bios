import { encodeAbiParameters, keccak256, toHex, type Hex } from "viem";

export const newSalt = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)));
export const newAgreementId = newSalt;

/** keccak256(abi.encode(salt, digest)). Never publish the digest or the salt: lab values are guessable. */
export function saltedCommitment(salt: Hex, digest: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [salt, digest]));
}
