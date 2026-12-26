export type PendingSubmissionRecord = Readonly<{
  id: string;
  accountId: string;
  networkId?: string;
  sourceAddress?: string;
  transactionHash?: string;
  intentKind?: string;
  intentKey?: string;
  state?: string;
  xdr?: string;
  createdAt?: Date;
  updatedAt?: Date;
}>;
export interface PendingSubmissionRepository {
  listUnresolved(networkId?: string): PendingSubmissionRecord[];
}
