import type { BalanceCacheRepository } from '../balance/BalanceCacheRepository';
import type { ContractAssetStore } from '../assets/contractAssets';
import type { ClaimableCacheStore } from '../claimable/createClaimableProduct';
import type { DappPermissionStore } from '../dapp-interaction/dappPermissionStore';
import type { HistoryCacheRepository } from '../history/HistoryCacheRepository';
import type { PendingSubmissionRepository } from '../transaction/pendingSubmission';
import { canKeepLegacyMnemonicDraft, isDeferredMnemonicSigner } from './pendingMnemonicDraft';
import type { AccountSignerRepository } from './AccountSignerRepository';

export type DeleteLocalAccountDependencies = Readonly<{
  repository: AccountSignerRepository;
  pendingSubmissions: PendingSubmissionRepository;
  historyCache: Pick<HistoryCacheRepository, 'clearPartition'>;
  balanceCache: Pick<BalanceCacheRepository, 'clearPartition'>;
  claimableCache: Pick<ClaimableCacheStore, 'clearPartition'>;
  contractAssets: Pick<ContractAssetStore, 'clearPartition'>;
  dappPermissions: Pick<DappPermissionStore, 'revokeAccount'>;
  cacheNetworkIds?: readonly string[];
  onDeleted?: () => void;
}>;

export function deleteLocalAccount(dependencies: DeleteLocalAccountDependencies, accountId: string): void {
  const account = dependencies.repository.getAccount(accountId);
  if (!account) {
    throw new Error('account-not-found');
  }

  if (dependencies.repository.listSignersForAccount(accountId).some(isDeferredMnemonicSigner))
    throw new Error('account-delete-requires-verified-backup');

  const hasUnresolvedSubmission = dependencies.pendingSubmissions
    .listUnresolved()
    .some(record => record.accountId === accountId);
  if (hasUnresolvedSubmission) {
    throw new Error('account-delete-blocked-by-pending-submission');
  }

  const remainingAccounts = dependencies.repository.listAccounts().filter(candidate => candidate.id !== accountId);
  if (!account.hidden && remainingAccounts.length > 0 && remainingAccounts.every(candidate => candidate.hidden)) {
    throw new Error('account-delete-requires-visible-account');
  }

  if (!canKeepLegacyMnemonicDraft(dependencies.repository, accountId)) {
    throw new Error('account-removal-blocked-by-pending-backup');
  }

  const sharesAddress = remainingAccounts.some(
    candidate => candidate.identityKind === 'classic' && candidate.address === account.address,
  );
  if (account.identityKind === 'classic' && !sharesAddress) {
    for (const networkId of new Set(dependencies.cacheNetworkIds ?? [account.networkId])) {
      dependencies.balanceCache.clearPartition({ networkId, accountAddress: account.address });
      dependencies.historyCache.clearPartition({ networkId, accountAddress: account.address });
      dependencies.claimableCache.clearPartition(networkId, account.address);
      dependencies.contractAssets.clearPartition(networkId, account.address);
    }
  }
  dependencies.dappPermissions.revokeAccount(accountId);
  dependencies.repository.deleteAccount(accountId);
  dependencies.onDeleted?.();
}
