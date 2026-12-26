import type { NetworkView } from './network';

export type Role = 'member' | 'provider';
export type Account = { id: string; name: string; role: Role };
export type DemoRun = { id: string; startedBy: string; startedAt: number; status: 'running' | 'done'; region?: string; window?: string; clinic?: string };
export type Snapshot = { account: Account; network: NetworkView; demoRun?: DemoRun | null };
