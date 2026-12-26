export type BalanceCachePartition = Readonly<{ networkId: string; accountAddress: string }>;
export interface BalanceCacheRepository {
  clearPartition(partition: BalanceCachePartition): void;
}
