import { makeFunctionReference } from 'convex/server';
import type { Snapshot } from '../src/lib/model';
export const current = makeFunctionReference<'query', { labSession?: string }, Snapshot | null>('coordination:current');
export const ensureMember = makeFunctionReference<'mutation', Record<string, never>, null>('coordination:ensureMember');
export const loginLab = makeFunctionReference<'mutation', { username: string; password: string }, { token: string; name: string; username: string }>('coordination:loginLab');
export const logoutLab = makeFunctionReference<'mutation', { labSession: string }, null>('coordination:logoutLab');
import type { DemoRun } from '../src/lib/model';
export const rememberDemoEmail = makeFunctionReference<'mutation', { email: string }, null>('coordination:rememberDemoEmail');
export const startDemoRun = makeFunctionReference<'mutation', { email?: string }, DemoRun | null>('coordination:startDemoRun');
export const setDemoPlan = makeFunctionReference<'mutation', { region: string; window: string; clinic: string; email?: string }, null>('coordination:setDemoPlan');
export const finishDemoRun = makeFunctionReference<'mutation', { labSession?: string }, null>('coordination:finishDemoRun');

import type { NetworkCommand, NetworkView } from '../src/lib/network';
export const submitNetwork = makeFunctionReference<'mutation', { command: NetworkCommand; requestId: string; labSession?: string }, NetworkView>('coordination:submitNetwork');

import type { RegistryProof } from "../src/lib/registry-model";
export const confirmRegistry = makeFunctionReference<'action', { proof: RegistryProof; labSession?: string }, null>('registry:confirm');
