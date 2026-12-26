export type DappPermissionStore = Readonly<{
  revokeAccount: (accountId: string) => void;
}>;
