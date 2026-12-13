import type { Realm } from './registry.js';

export type Edition = 'Java' | 'Bedrock';
// Planned initial execution adapter. Actual service remains unavailable until qualified.
export const requestEditions: readonly Edition[] = ['Java'];
export interface WhitelistRequest {
  realmId: string;
  edition: Edition;
  username: string;
  reason: string;
}

export function eligibleEditions(realm: Realm, supported: readonly Edition[]): Edition[] {
  if (!realm.visible || !realm.acceptWhitelistRequests || realm.availability !== 'active') return [];
  return [...new Set(supported)].filter((edition) => realm.editions.includes(edition));
}

export function eligibleRealms(entries: readonly Realm[], supported: readonly Edition[]): Realm[] {
  return entries.filter((realm) => eligibleEditions(realm, supported).length > 0);
}

// Initial Java adapter only. Bedrock names need their own qualified validation/command contract.
export function validateRequest(input: unknown, entries: readonly Realm[]): WhitelistRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid request.');
  const data = input as Record<string, unknown>;
  if (Object.keys(data).some((key) => !['realmId', 'edition', 'username', 'reason'].includes(key)))
    throw new Error('Invalid request fields.');
  const realm = entries.find((entry) => entry.id === data.realmId);
  if (!realm || data.edition !== 'Java' || !eligibleEditions(realm, requestEditions).includes(data.edition))
    throw new Error('World or edition unavailable.');
  if (typeof data.username !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(data.username))
    throw new Error('Invalid Java username.');
  const reason = data.reason === undefined ? '' : data.reason;
  if (typeof reason !== 'string' || reason.length > 240 || /[\u0000-\u001f\u007f]/.test(reason))
    throw new Error('Invalid reason.');
  return { realmId: realm.id, edition: data.edition, username: data.username, reason: reason.trim() };
}
