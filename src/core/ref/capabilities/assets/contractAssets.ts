export interface ContractAssetStore {
  clearPartition(networkId: string, accountAddress: string): void;
}
