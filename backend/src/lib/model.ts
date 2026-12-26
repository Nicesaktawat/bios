import type { NetworkView } from './network';

export type Role = 'member' | 'provider';
export type Account = { id: string; name: string; role: Role };
export type Snapshot = { account: Account; network: NetworkView };
