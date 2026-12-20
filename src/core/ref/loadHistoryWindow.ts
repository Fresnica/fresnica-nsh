import type { HistoryEntry } from './historyTypes';

function retainReferenceEvidence(entry: HistoryEntry, _prior: HistoryEntry | undefined): HistoryEntry { return entry; }

export function mergeHistoryEntries(fresh: readonly HistoryEntry[], older: readonly HistoryEntry[]): HistoryEntry[] {
  const byId = new Map(older.map(entry => [entry.id, entry]));
  fresh.forEach(entry => byId.set(entry.id, retainReferenceEvidence(entry, byId.get(entry.id))));
  return [...byId.values()].sort((a, b) => {
    if (/^\d+$/.test(a.pagingToken) && /^\d+$/.test(b.pagingToken)) {
      const left = BigInt(a.pagingToken);
      const right = BigInt(b.pagingToken);
      return left === right ? 0 : left > right ? -1 : 1;
    }
    return Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
  });
}
