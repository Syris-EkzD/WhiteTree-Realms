import type { Realm } from './registry.js';

export type Edition = 'Java' | 'Bedrock';
export type EmailVerificationMode = 'disabled' | 'required';
export type ApprovalMode = 'manual' | 'automatic';
export type EligibilityMode = 'manual_review' | 'configured';
export const requestEditions: readonly Edition[] = ['Java'];

export interface WhitelistRequest {
  realmId: string;
  edition: Edition;
  username: string;
  reason: string;
  email?: string;
  emailVerification: EmailVerificationMode;
  approvalMode: ApprovalMode;
  eligibilityMode: EligibilityMode;
}

export function eligibleEditions(realm: Realm, supported: readonly Edition[]): Edition[] {
  if (!realm.visible || !realm.acceptWhitelistRequests || realm.availability !== 'active') return [];
  return [...new Set(supported)].filter((edition) => realm.editions.includes(edition));
}

export function eligibleRealms(entries: readonly Realm[], supported: readonly Edition[]): Realm[] {
  return entries.filter((realm) => eligibleEditions(realm, supported).length > 0);
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Email address required.');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
    throw new Error('Invalid email address.');
  return email;
}

// All policy values are derived from the trusted realm registry. Clients cannot
// choose verification, approval, eligibility, or execution behavior.
export function validateRequest(input: unknown, entries: readonly Realm[]): WhitelistRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid request.');
  const data = input as Record<string, unknown>;
  if (Object.keys(data).some((key) => !['realmId', 'edition', 'username', 'reason', 'email'].includes(key)))
    throw new Error('Invalid request fields.');
  const realm = entries.find((entry) => entry.id === data.realmId);
  if (!realm || data.edition !== 'Java' || !eligibleEditions(realm, requestEditions).includes(data.edition))
    throw new Error('World or edition unavailable.');
  if (typeof data.username !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(data.username))
    throw new Error('Invalid Java username.');
  const reason = data.reason === undefined ? '' : data.reason;
  if (typeof reason !== 'string' || reason.length > 240 || /[\u0000-\u001f\u007f]/.test(reason))
    throw new Error('Invalid reason.');

  const email = realm.accessPolicy.emailVerification === 'required'
    ? normalizeEmail(data.email)
    : undefined;
  if (realm.accessPolicy.emailVerification === 'disabled' && data.email !== undefined)
    throw new Error('Email collection is disabled for this realm.');

  return {
    realmId: realm.id,
    edition: data.edition,
    username: data.username,
    reason: reason.trim(),
    ...(email ? {email} : {}),
    emailVerification: realm.accessPolicy.emailVerification,
    approvalMode: realm.accessPolicy.approvalMode,
    eligibilityMode: realm.accessPolicy.eligibilityMode,
  };
}
