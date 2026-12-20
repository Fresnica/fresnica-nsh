export type NetworkId = 'stellar-mainnet' | 'stellar-testnet';
export const NETWORKS = Object.freeze({
  'stellar-mainnet': Object.freeze({
    id: 'stellar-mainnet' as const,
    isMainnet: true,
    horizonUrl: 'https://horizon.stellar.org',
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
  }),
  'stellar-testnet': Object.freeze({
    id: 'stellar-testnet' as const,
    isMainnet: false,
    horizonUrl: 'https://horizon-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
  }),
});
export type NetworkProfile = Readonly<{
  id: NetworkId;
  isMainnet: boolean;
  horizonUrl: string;
  networkPassphrase: string;
}>;
export type NetworkPreferences = Readonly<{
  developerMode: boolean;
  selectionConfirmed: boolean;
  retainedTestnet?: boolean;
  externalDappLogosEnabled?: boolean;
  dappLogoCacheEpoch?: number;
  externalTokenImagesEnabled?: boolean;
  tokenIconCacheEpoch?: number;
  externalAccountAvatarsEnabled?: boolean;
  externalAccountAvatarsConsentVersion?: 1 | 2;
  accountAvatarCacheEpoch?: number;
  networkId: NetworkId;
  endpoints: Readonly<Record<NetworkId, string>>;
  customNodes: Readonly<Record<NetworkId, readonly string[]>>;
}>;
export type NetworkPreferenceStore = Readonly<{
  load: () => NetworkPreferences | undefined;
  save: (preferences: NetworkPreferences) => void;
}>;
export const DEFAULT_NETWORK_PREFERENCES: NetworkPreferences = Object.freeze({
  developerMode: false,
  selectionConfirmed: true,
  externalDappLogosEnabled: true,
  externalTokenImagesEnabled: true,
  externalAccountAvatarsEnabled: false,
  networkId: 'stellar-mainnet',
  endpoints: Object.freeze({
    'stellar-mainnet': NETWORKS['stellar-mainnet'].horizonUrl,
    'stellar-testnet': NETWORKS['stellar-testnet'].horizonUrl,
  }),
  customNodes: Object.freeze({ 'stellar-mainnet': Object.freeze([]), 'stellar-testnet': Object.freeze([]) }),
});
export function normalizeHorizonEndpoint(input: string): string {
  if (typeof input !== 'string' || input.length > 2048 || !input.trim()) throw new Error('invalid-endpoint');
  const url = new URL(input.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('invalid-endpoint');
  return url.toString().replace(/\/+$/, '');
}
export function validateNetworkPreferences(value: unknown): NetworkPreferences {
  const fail = (): never => {
    throw new Error('invalid-network-preferences');
  };
  if (!value || typeof value !== 'object') return fail();
  const v = value as Record<string, unknown>;
  const tokenIconCacheEpoch = v.tokenIconCacheEpoch;
  const dappLogoCacheEpoch = v.dappLogoCacheEpoch;
  const avatarCacheEpoch = v.accountAvatarCacheEpoch;
  if (
    (v.retainedTestnet !== undefined && typeof v.retainedTestnet !== 'boolean') ||
    (v.externalAccountAvatarsConsentVersion !== undefined &&
      v.externalAccountAvatarsConsentVersion !== 1 &&
      v.externalAccountAvatarsConsentVersion !== 2) ||
    (avatarCacheEpoch !== undefined &&
      (typeof avatarCacheEpoch !== 'number' || !Number.isSafeInteger(avatarCacheEpoch) || avatarCacheEpoch < 0)) ||
    (v.externalAccountAvatarsEnabled !== undefined && typeof v.externalAccountAvatarsEnabled !== 'boolean') ||
    (v.externalDappLogosEnabled !== undefined && typeof v.externalDappLogosEnabled !== 'boolean') ||
    (dappLogoCacheEpoch !== undefined &&
      (typeof dappLogoCacheEpoch !== 'number' ||
        !Number.isSafeInteger(dappLogoCacheEpoch) ||
        dappLogoCacheEpoch < 0)) ||
    (v.externalTokenImagesEnabled !== undefined && typeof v.externalTokenImagesEnabled !== 'boolean') ||
    (tokenIconCacheEpoch !== undefined &&
      (typeof tokenIconCacheEpoch !== 'number' ||
        !Number.isSafeInteger(tokenIconCacheEpoch) ||
        tokenIconCacheEpoch < 0)) ||
    typeof v.selectionConfirmed !== 'boolean' ||
    typeof v.developerMode !== 'boolean' ||
    (v.networkId !== 'stellar-mainnet' && v.networkId !== 'stellar-testnet')
  )
    return fail();
  if (!v.endpoints || typeof v.endpoints !== 'object' || !v.customNodes || typeof v.customNodes !== 'object')
    return fail();
  const endpoints = {} as Record<NetworkId, string>;
  const customNodes = {} as Record<NetworkId, readonly string[]>;
  for (const id of Object.keys(NETWORKS) as NetworkId[]) {
    const nodes = (v.customNodes as Record<string, unknown>)[id];
    const selected = (v.endpoints as Record<string, unknown>)[id];
    if (!Array.isArray(nodes) || nodes.length > 20 || typeof selected !== 'string') return fail();
    try {
      const normalized = nodes.map(node => {
        if (typeof node !== 'string') return fail();
        return normalizeHorizonEndpoint(node);
      });
      if (new Set(normalized).size !== normalized.length || normalized.includes(NETWORKS[id].horizonUrl)) return fail();
      endpoints[id] = normalizeHorizonEndpoint(selected);
      if (![NETWORKS[id].horizonUrl, ...normalized].includes(endpoints[id])) return fail();
      customNodes[id] = Object.freeze(normalized);
    } catch {
      return fail();
    }
  }
  if (!v.developerMode) {
    const builtin = NETWORKS[v.networkId].horizonUrl;
    const selected = endpoints[v.networkId];
    if (v.networkId === 'stellar-testnet') {
      if (v.retainedTestnet !== true || selected !== builtin) return fail();
    } else if (selected !== builtin && !customNodes[v.networkId].includes(selected)) {
      return fail();
    }
  }
  return Object.freeze({
    ...(v.retainedTestnet === true ? { retainedTestnet: true } : {}),
    developerMode: v.developerMode,
    selectionConfirmed: v.selectionConfirmed,
    externalDappLogosEnabled: v.externalDappLogosEnabled !== false,
    ...(typeof dappLogoCacheEpoch === 'number' ? { dappLogoCacheEpoch } : {}),
    externalTokenImagesEnabled: v.externalTokenImagesEnabled !== false,
    ...(typeof tokenIconCacheEpoch === 'number' ? { tokenIconCacheEpoch } : {}),
    externalAccountAvatarsEnabled:
      v.externalAccountAvatarsConsentVersion === 2 && v.externalAccountAvatarsEnabled === true,
    ...(v.externalAccountAvatarsConsentVersion === 2 ? { externalAccountAvatarsConsentVersion: 2 as const } : {}),
    ...(typeof avatarCacheEpoch === 'number' ? { accountAvatarCacheEpoch: avatarCacheEpoch } : {}),
    networkId: v.networkId,
    endpoints: Object.freeze(endpoints),
    customNodes: Object.freeze(customNodes),
  });
}
export function selectedNetwork(preferences: NetworkPreferences): NetworkProfile {
  return Object.freeze({
    ...NETWORKS[preferences.networkId],
    horizonUrl: preferences.endpoints[preferences.networkId],
  }) as NetworkProfile;
}

// Developer Mode reveals Testnet. Mainnet custom endpoints stay usable without it.
// A retained Testnet partition may keep its built-in node, not a custom one.
export function isNodeAvailable(preferences: NetworkPreferences, id: NetworkId, endpoint: string): boolean {
  if (preferences.developerMode) return true;
  if (id === 'stellar-mainnet') {
    return endpoint === NETWORKS[id].horizonUrl || preferences.customNodes[id].includes(endpoint);
  }
  return preferences.retainedTestnet === true && endpoint === NETWORKS[id].horizonUrl;
}
