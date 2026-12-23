// Fresnica NSH keeps its baseline WalletConnect v2 entry points enabled.
// Pairing discovers a proposal; only explicit approval creates a session.
export const WALLET_CONNECT_ENABLED: boolean = true;

export function isWalletConnectUri(value: string): boolean {
  return /^wc:/i.test(value.trim());
}

export function requireWalletConnectEnabled(): void {
  if (!WALLET_CONNECT_ENABLED) throw new Error("walletconnect-disabled");
}
