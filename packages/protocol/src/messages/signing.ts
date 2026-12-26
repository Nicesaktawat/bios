import {
  isAddressEqual, keccak256, recoverTypedDataAddress, stringToHex,
  type Address, type Hex, type LocalAccount, type TypedDataDefinition,
} from "viem";
import { z } from "zod";
import { newSalt } from "../chain/commitment.ts";
import { termsDomain, termsTypes, type Terms } from "../chain/terms.ts";
import { AgentDelegation, toJson, zBytes32, zHex } from "./types.ts";

export type Domain = { chainId: number; escrow: Address };

/** For messages between agents. On-chain `Terms` use the escrow's own domain. */
const domain = ({ chainId, escrow }: Domain) =>
  ({ name: "ProactiveLongevity", version: "1", chainId, verifyingContract: escrow }) as const;

const types = {
  AgentDelegation: [
    { name: "member", type: "address" }, { name: "agent", type: "address" }, { name: "expiresAt", type: "uint64" },
  ],
  AgentRequest: [
    { name: "provider", type: "address" }, { name: "method", type: "string" }, { name: "path", type: "string" },
    { name: "bodyHash", type: "bytes32" }, { name: "issuedAt", type: "uint64" }, { name: "nonce", type: "bytes32" },
  ],
  LabReport: [{ name: "agreementId", type: "bytes32" }, { name: "digest", type: "bytes32" }],
} as const;

export const termsTypedData = (d: Domain, message: Terms) =>
  ({ domain: termsDomain(d.chainId, d.escrow), types: termsTypes, primaryType: "Terms", message }) as const;
export const delegationTypedData = (d: Domain, message: AgentDelegation) =>
  ({ domain: domain(d), types: { AgentDelegation: types.AgentDelegation }, primaryType: "AgentDelegation", message }) as const;
export const reportTypedData = (d: Domain, message: { agreementId: Hex; digest: Hex }) =>
  ({ domain: domain(d), types: { LabReport: types.LabReport }, primaryType: "LabReport", message }) as const;

export async function signedBy(signer: Address, data: unknown, signature: Hex) {
  try {
    return isAddressEqual(signer, await recoverTypedDataAddress({ ...(data as TypedDataDefinition), signature }));
  } catch {
    return false;
  }
}

export const digestOf = (text: string) => keccak256(stringToHex(text));

/** For servers on the member's or lab's own machine. Any website can call localhost, and DNS rebinding can fake the host. */
export function isLocalRequest(url: string, origin: string | undefined, allowedOrigins: string[]) {
  return ["127.0.0.1", "localhost"].includes(new URL(url).hostname) && (!origin || allowedOrigins.includes(origin));
}

// --- Agent-to-agent request authentication ---

/** Agents talk over MCP. The signed proof travels in the `_meta` of each tool call. */
export const AUTH_META = "plc/auth";
export const toolRequest = (provider: Address, tool: string, args: string) => ({ provider, method: "tools/call", path: tool, body: args });
const MAX_SKEW_SECONDS = 120;

export const Delegated = z.strictObject({ delegation: AgentDelegation, delegationSignature: zHex });
export type Delegated = z.infer<typeof Delegated>;
const AuthHeader = z.strictObject({
  ...Delegated.shape, issuedAt: z.number().int(), nonce: zBytes32, signature: zHex,
});

type RequestParts = { provider: Address; method: string; path: string; body: string };
const requestTypedData = (d: Domain, r: RequestParts, issuedAt: number, nonce: Hex) => ({
  domain: domain(d), types: { AgentRequest: types.AgentRequest }, primaryType: "AgentRequest",
  message: {
    provider: r.provider, method: r.method, path: r.path, bodyHash: digestOf(r.body), issuedAt: BigInt(issuedAt), nonce,
  },
}) as const;

export async function signAgentRequest(d: Domain, agent: LocalAccount, delegated: Delegated, r: RequestParts, now: number) {
  const nonce = newSalt();
  const signature = await agent.signTypedData(requestTypedData(d, r, now, nonce));
  return btoa(toJson({ ...delegated, issuedAt: now, nonce, signature }));
}

/** Returns the member the agent acts for, or throws. The caller must reject a nonce it has seen before. */
export async function verifyAgentRequest(d: Domain, header: string | undefined, r: RequestParts, now: number) {
  let auth: z.infer<typeof AuthHeader>;
  try {
    auth = AuthHeader.parse(JSON.parse(atob(header ?? "")));
  } catch {
    throw new Error("missing or malformed agent authentication");
  }
  const { delegation } = auth;
  if (delegation.expiresAt <= BigInt(now)) throw new Error("delegation expired");
  if (Math.abs(now - auth.issuedAt) > MAX_SKEW_SECONDS) throw new Error("request expired");
  if (!await signedBy(delegation.member, delegationTypedData(d, delegation), auth.delegationSignature)) {
    throw new Error("delegation not signed by the member");
  }
  if (!await signedBy(delegation.agent, requestTypedData(d, r, auth.issuedAt, auth.nonce), auth.signature)) {
    throw new Error("request not signed by the delegated agent");
  }
  return { member: delegation.member, nonce: auth.nonce };
}
