import { formatPublicAddress, formatPublicIdentifier } from './formatPublicAddress';

// This projection is for presentation only. Never use it for identity matching.
const addressToken = /^(?:[GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/;
const reviewToken = /\b(?:[GC][A-Z2-7]{55}|M[A-Z2-7]{68}|[0-9a-fA-F]{64}(?:[0-9a-fA-F]{8})?)\b/g;

function compactReviewToken(value: string): string {
  return addressToken.test(value) ? formatPublicAddress(value) : formatPublicIdentifier(value, 6);
}

export function findReviewValueCollisions(values: readonly (string | undefined)[]): ReadonlySet<string> {
  const firstBySummary = new Map<string, string>();
  const collisions = new Set<string>();
  for (const value of values) {
    for (const [full] of (value ?? '').matchAll(reviewToken)) {
      const summary = compactReviewToken(full);
      const previous = firstBySummary.get(summary);
      if (previous === undefined) firstBySummary.set(summary, full);
      else if (previous !== full) {
        collisions.add(previous);
        collisions.add(full);
      }
    }
  }
  return collisions;
}

export function hasReviewValueCollision(value: string, collisions: ReadonlySet<string>): boolean {
  for (const [token] of value.matchAll(reviewToken)) {
    if (collisions.has(token)) return true;
  }
  return false;
}

export function compactReviewValue(value: string): string {
  const collisions = findReviewValueCollisions([value]);
  return value.replace(reviewToken, full => (collisions.has(full) ? full : compactReviewToken(full)));
}
