export type HistoryCachePartition = Readonly<{ networkId: string; accountAddress: string }>;
export interface HistoryCacheRepository {
  clearPartition(partition: HistoryCachePartition): void;
}
