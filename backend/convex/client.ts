import { makeFunctionReference } from 'convex/server';
import type { Snapshot } from '../src/lib/model';
export const current = makeFunctionReference<'query', Record<string, never>, Snapshot | null>('coordination:current');
export const ensureMember = makeFunctionReference<'mutation', Record<string, never>, null>('coordination:ensureMember');

import type { NetworkCommand, NetworkView } from '../src/lib/network';
export const submitNetwork = makeFunctionReference<'mutation', { command: NetworkCommand; requestId: string }, NetworkView>('coordination:submitNetwork');

import type { RegistryProof } from "../src/lib/registry-model";
export const confirmRegistry = makeFunctionReference<'action', { proof: RegistryProof }, null>('registry:confirm');
