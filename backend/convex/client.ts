import { makeFunctionReference } from 'convex/server';
import type { Snapshot } from '../src/lib/model';
export const current = makeFunctionReference<'query', { labSession?: string }, Snapshot | null>('coordination:current');
export const ensureMember = makeFunctionReference<'mutation', Record<string, never>, null>('coordination:ensureMember');
export const loginLab = makeFunctionReference<'mutation', { username: string; password: string }, { token: string; name: string; username: string }>('coordination:loginLab');
export const logoutLab = makeFunctionReference<'mutation', { labSession: string }, null>('coordination:logoutLab');

import type { NetworkCommand, NetworkView } from '../src/lib/network';
export const submitNetwork = makeFunctionReference<'mutation', { command: NetworkCommand; requestId: string; labSession?: string }, NetworkView>('coordination:submitNetwork');

import type { RegistryProof } from "../src/lib/registry-model";
export const confirmRegistry = makeFunctionReference<'action', { proof: RegistryProof; labSession?: string }, null>('registry:confirm');
