import { monitoringAddress, type Realm } from './registry.js';
export type State = 'checking' | 'online' | 'offline' | 'unknown' | 'maintenance' | 'inactive';
export interface Status {
  state: State;
  players: number | null;
  max: number | null;
  version: string | null;
  checkedAt: number | null;
  note: string;
}
export function status(state: State, note: string): Status {
  return { state, players: null, max: null, version: null, checkedAt: null, note };
}
function record(x: unknown): Record<string, unknown> | null {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : null;
}
function count(x: unknown): number | null {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : null;
}
export function parseStatus(body: unknown, now = Date.now()): Status {
  const data = record(body);
  if (!data || typeof data.online !== 'boolean')
    return status('unknown', 'Invalid monitoring response.');
  const checkedAt = count(data.retrieved_at);
  const expires = count(data.expires_at);
  if (
    checkedAt === null ||
    expires === null ||
    checkedAt <= 0 ||
    checkedAt > now + 60_000 ||
    expires < checkedAt ||
    expires <= now
  )
    return status('unknown', 'Monitoring response is stale or invalid.');
  if (!data.online)
    return { ...status('offline', 'Public Java endpoint reported unreachable.'), checkedAt };
  const players = record(data.players);
  const version = record(data.version);
  const clean = typeof version?.name_clean === 'string' ? version.name_clean.trim().slice(0, 100) : '';
  return {
    state: 'online',
    players: count(players?.online),
    max: count(players?.max),
    version: clean || null,
    checkedAt,
    note: 'Public Java endpoint responded.',
  };
}
export function initialRealmStatus(realm: Realm): Status {
  if (!realm.visible) return status('unknown', 'Not listed.');
  if (realm.availability !== 'active')
    return status(realm.availability, 'Administrator-declared availability.');
  if (!realm.publicMonitoring) return status('unknown', 'Public monitoring disabled.');
  if (!monitoringAddress(realm))
    return status('unknown', 'Public Java monitoring address not configured.');
  return status('checking', 'Checking availability.');
}
export async function checkRealm(realm: Realm, request: typeof fetch = fetch): Promise<Status> {
  const address = monitoringAddress(realm);
  if (!address) return initialRealmStatus(realm);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await request(
      `https://api.mcstatus.io/v2/status/java/${encodeURIComponent(address)}?query=false`,
      {
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      },
    );
    if (!response.ok) return status('unknown', 'Monitoring provider unavailable.');
    return parseStatus(await response.json());
  } catch {
    return status('unknown', 'Monitoring request failed.');
  } finally {
    clearTimeout(timer);
  }
}
export function summarize(states: readonly Status[]) {
  const reachable = states.filter((s) => s.state === 'online');
  const unknown = states.some((s) => s.state !== 'online' && s.state !== 'offline');
  const countsKnown = reachable.every((s) => s.players !== null);
  return {
    online: unknown && reachable.length === 0 ? '—' : `${reachable.length}${unknown ? '+' : ''}`,
    players:
      !countsKnown || (unknown && reachable.length === 0)
        ? '—'
        : `${reachable.reduce((sum, s) => sum + (s.players ?? 0), 0)}${unknown ? '+' : ''}`,
  };
}
export function safeLink(value: string | null, allowedHosts: readonly string[]): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      allowedHosts.some((h) => u.hostname === h || u.hostname.endsWith('.' + h))
      ? u.href
      : null;
  } catch {
    return null;
  }
}
