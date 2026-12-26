export interface ClaimableCacheStore {
  clearPartition(networkId: string, accountAddress: string): void;
}
