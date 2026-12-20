export function formatPublicAddress(value: string): string {
  return formatPublicIdentifier(value, 4);
}

// Non-address identifiers (hashes, pool/claimable IDs) keep their own display width.
export function formatPublicIdentifier(value: string, edge = 4): string {
  const normalized = value.trim();
  if (normalized.length <= edge * 2) {
    return normalized;
  }
  return `${normalized.slice(0, edge)}...${normalized.slice(-edge)}`;
}
