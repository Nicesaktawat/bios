import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { demoProfiles, type DemoProfile } from './seed';
import { settleLiveDeals } from './deal';
import { defaultPolicy, emptyNetwork, networkView, pendingDeals, runNetwork, service, type NetworkCommand, type NetworkState } from './network';

function seedNetwork(): NetworkState {
  const result = emptyNetwork();
  for (const profile of demoProfiles) {
    const id = 'demo-' + profile.id;
    result.agents.push({ id: randomUUID(), owner: id, role: profile.role === 'provider' ? 'provider' : 'personal', active: false });
    if (profile.role === 'provider') result.policies.push({ id, name: profile.name, ...defaultPolicy });
  }
  const id = randomUUID();
  const agent = randomUUID();
  result.campaigns.push({ id, agent, serviceId: service.id, region: 'Chiang Mai', window: 'Weekday mornings', closesAt: Date.now() + 604800000, rfq: false });
  result.agents.push({ id: agent, owner: 'campaign/' + id, role: 'collective', campaign: id, active: true });
  return result;
}

let db: DatabaseSync | undefined;

function database() {
  if (db) return db;
  const path = process.env.BIOS_DEMO_DB || resolve(process.cwd(), '.data', 'bios.sqlite');
  mkdirSync(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path);
  connection.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS network (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL);`);
  if (!connection.prepare('SELECT id FROM network WHERE id=1').get()) connection.prepare('INSERT OR IGNORE INTO network VALUES (1, ?)').run(JSON.stringify(seedNetwork()));
  db = connection;
  return connection;
}

function demoAccount(id: string) {
  const profile = demoProfiles.find(item => 'demo-' + item.id === id);
  if (!profile) throw new Error('Session expired.');
  return { id, name: profile.name, role: profile.role };
}

export function demoEnabled() {
  return process.env.BIOS_DEMO_MODE === 'true' || (process.env.BIOS_DEMO_MODE !== 'false' && process.env.NODE_ENV === 'development');
}

export function session(account: DemoProfile, previous?: string) {
  const token = randomUUID();
  const connection = database();
  connection.prepare('DELETE FROM sessions WHERE expires < ? OR token = ?').run(Date.now(), previous ?? '');
  connection.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(token, `demo-${account}`, Date.now() + 86400000);
  return token;
}

export function identity(token?: string) {
  if (!token) return null;
  const result = database().prepare('SELECT account FROM sessions WHERE token=? AND expires>?').get(token, Date.now());
  return typeof result?.account === 'string' ? result.account : null;
}

export function view(id: string) {
  const account = demoAccount(id);
  return { account, network: networkView(readNetwork(), account, Date.now()) };
}

function readNetwork(connection = database()): NetworkState {
  const state = JSON.parse(String(connection.prepare('SELECT body FROM network WHERE id=1').get()?.body)) as NetworkState;
  for (const policy of state.policies) policy.name ??= demoAccount(policy.id).name;
  return state;
}

export function updateNetwork(actorId: string, update: (state: NetworkState) => void) {
  const connection = database();
  connection.exec('BEGIN IMMEDIATE');
  try {
    const state = readNetwork(connection);
    update(state);
    connection.prepare('UPDATE network SET body=? WHERE id=1').run(JSON.stringify(state));
    connection.exec('COMMIT');
  } catch (error) {
    connection.exec('ROLLBACK');
    throw error;
  }
  return view(actorId);
}

let dealing = Promise.resolve();

export function applyNetwork(actorId: string, command: NetworkCommand, request: string) {
  const actor = demoAccount(actorId);
  const snapshot = updateNetwork(actorId, state => runNetwork(state, actor, command, request, Date.now()));
  if (pendingDeals(readNetwork(), Date.now()).length) {
    dealing = dealing.then(() => settleLiveDeals(readNetwork, update => updateNetwork(actorId, update))).catch(() => undefined);
  }
  return snapshot;
}

export function dealsPending() {
  return pendingDeals(readNetwork(), Date.now()).length > 0;
}
