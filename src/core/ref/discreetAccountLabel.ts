import type { AccountRecord } from './capabilities/account/types';
import { formatPublicAddress } from './formatPublicAddress';

export function discreetAccountLabel({ label, address }: Pick<AccountRecord, 'label' | 'address'>): string | undefined {
  const name = label.trim();
  const normalized = name.toUpperCase();
  const publicKey = address.toUpperCase();
  if (
    !name ||
    normalized.includes(publicKey) ||
    normalized.includes(formatPublicAddress(publicKey)) ||
    /[GC][A-Z2-7]{55}|M[A-Z2-7]{68}/.test(normalized)
  )
    return undefined;
  return name;
}
