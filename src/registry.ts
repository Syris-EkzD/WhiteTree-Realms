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
}
// Only publish owner-confirmed public connection details. Never add AMP credentials or webhooks.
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
  },
  {
    id: 'arcane-homestead-lite',
    name: 'Arcane Homestead Lite',
    editions: [],
    version: null,
    javaAddress: null,
    bedrockJoinUrl: null,
    modpack: null,
    availability: 'active',
    visible: true,
  },
];
export const discordInvite: string | null = null;
