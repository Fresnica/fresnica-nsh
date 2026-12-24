import { formatPublicAddress } from './formatPublicAddress';

export function discreetAccountLabel({ label, address }: Readonly<{label:string;address:string}>): string | undefined {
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
