import type {HistoryEntry} from '../ref/historyTypes';
// Minimal adapter for the original seedCachedClaimableProof read port. Persistence remains in Rust.
export interface HistoryCacheRepository {
  getSnapshot(partition:{networkId:string;accountAddress:string}):{entries:readonly HistoryEntry[]}|undefined;
}
