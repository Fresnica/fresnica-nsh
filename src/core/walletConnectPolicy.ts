// Match Fresnica Mobile: WalletConnect is not shipped as an enabled entry point.
// Keep the implementation and saved data intact for a future deliberate rollout.
export const WALLET_CONNECT_ENABLED: boolean = false;

export function isWalletConnectUri(value: string): boolean {
  return /^wc:/i.test(value.trim());
}

export function requireWalletConnectEnabled(): void {
  if (!WALLET_CONNECT_ENABLED) throw new Error("walletconnect-disabled");
}
