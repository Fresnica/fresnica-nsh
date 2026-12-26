import type { AccountIdentityKind } from './types';

export function isAccountReadOnly(identityKind: AccountIdentityKind, canSign: boolean): boolean {
  return identityKind !== 'classic' || !canSign;
}
