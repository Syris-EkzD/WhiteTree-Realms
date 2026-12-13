export interface Realm {
  id: string;
  name: string;
  editions: readonly string[];
  version: string | null;
  javaAddress: string | null;
  bedrockJoinUrl: string | null;
  modpack: string | null;
  availability: 'active' | 'maintenance' | 'inactive';
  visible: boolean;
  showConnectionDetails: boolean;
  publicMonitoring: boolean;
  acceptWhitelistRequests: boolean;
  accessPolicy: {
    emailVerification: 'disabled' | 'required';
    approvalMode: 'manual' | 'automatic';
    eligibilityMode: 'manual_review' | 'configured';
  };
}
// All registry content is public, even when omitted from the rendered page.
// Never commit private addresses, credentials or webhooks.
export const realms: readonly Realm[] = [
  {
    id: 'pookiebear',
    name: 'PookieBear World',
    editions: ['Java', 'Bedrock'],
    version: '26.3',
    javaAddress: null,
    bedrockJoinUrl: null,
    modpack: null,
    availability: 'active',
    visible: true,
    showConnectionDetails: true,
    publicMonitoring: true,
    acceptWhitelistRequests: false,
    accessPolicy: {emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'},
  },
  {
    id: 'arcane-homestead-lite',
    name: 'Arcane Homestead Lite',
    editions: ['Java'],
    version: '1.21.1',
    javaAddress: null,
    bedrockJoinUrl: null,
    modpack: 'NeoForge for Minecraft 1.21.1; custom modlist (ask the administrator for matching versions).',
    availability: 'active',
    visible: true,
    showConnectionDetails: false,
    publicMonitoring: false,
    acceptWhitelistRequests: true,
    accessPolicy: {emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'},
  },
];
export const discordInvite: string | null = 'https://discord.gg/u3FGYpBet';

export function showsConnectionDetails(realm: Realm): boolean {
  return realm.visible && realm.showConnectionDetails;
}

export function monitoringAddress(realm: Realm): string | null {
  return realm.visible && realm.publicMonitoring && realm.availability === 'active' &&
    realm.editions.includes('Java') ? realm.javaAddress : null;
}

// Catches contradictory endpoint configuration in CI; not a secret scanner.
export function validateRegistry(entries: readonly Realm[]): void {
  const ids = new Set<string>();
  for (const realm of entries) {
    if (!realm.id || ids.has(realm.id)) throw new Error('Realm IDs must be nonempty and unique.');
    ids.add(realm.id);
    if (!realm.accessPolicy ||
        !['disabled','required'].includes(realm.accessPolicy.emailVerification) ||
        !['manual','automatic'].includes(realm.accessPolicy.approvalMode) ||
        !['manual_review','configured'].includes(realm.accessPolicy.eligibilityMode) ||
        (realm.accessPolicy.approvalMode === 'automatic' && realm.accessPolicy.eligibilityMode !== 'configured')) {
      throw new Error(`Invalid access policy: ${realm.id}`);
    }
    const javaPublic = realm.visible && realm.editions.includes('Java') &&
      (realm.showConnectionDetails || realm.publicMonitoring);
    const bedrockPublic = showsConnectionDetails(realm) && realm.editions.includes('Bedrock');
    if ((!javaPublic && realm.javaAddress !== null) ||
        (!bedrockPublic && realm.bedrockJoinUrl !== null)) {
      throw new Error(`Omit nonpublic connection details from the registry: ${realm.id}`);
    }
  }
}
