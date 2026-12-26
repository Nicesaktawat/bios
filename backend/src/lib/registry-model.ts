import { parseAbi, type Hex } from 'viem';
import { z } from 'zod';

export const registryAbi = parseAbi([
  'function registerAgent(bytes32 id)',
  'function registerAgreement(bytes32 id, bytes32 terms)',
  'event AgentRegistered(address indexed owner, bytes32 indexed id)',
  'event AgreementRegistered(address indexed owner, bytes32 indexed id, bytes32 terms)',
]);

export const registryTarget = z.object({ kind: z.enum(['agent', 'booking']), id: z.string().min(1).max(120) }).strict();
export const registryProof = registryTarget.extend({
  hash: z.string().regex(/^0x[0-9a-f]{64}$/i),
  signature: z.string().regex(/^0x[0-9a-f]{130}$/i),
}).strict();
export type RegistryTarget = z.infer<typeof registryTarget>;
export type RegistryProof = z.infer<typeof registryProof>;
export type RegistryConfig = { address: Hex; chainId: number };
export type RegistryPayload = { registry: RegistryConfig; id: Hex; terms?: Hex };

export function proofMessage(target: RegistryTarget, payload: RegistryPayload, hash: string) {
  return `BIOS registry confirmation\nChain: ${payload.registry.chainId}\nRegistry: ${payload.registry.address.toLowerCase()}\nRecord: ${target.kind}/${target.id}\nTransaction: ${hash.toLowerCase()}`;
}
