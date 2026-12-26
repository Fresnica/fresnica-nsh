import type { FresnicaBridge } from "fresnica/native";
import type { AccountSignerRepository } from "../../core/ref/capabilities/account/AccountSignerRepository";
import {
  canUpgradeWatchOnlyAccount,
  commitGeneratedMnemonicDraft,
  prepareGeneratedMnemonicDrafts,
  refreshGeneratedMnemonicDraft,
  registerWatchOnlyAccount,
  upgradeWatchOnlyAccount,
  type GeneratedMnemonicDraft,
  type GeneratedMnemonicDrafts,
  type ProvisionedAccount,
} from "../../core/ref/capabilities/account/provisionAccount";
import {
  importExistingWalletAccount,
  type ExistingWalletImportInput,
  type ExistingWalletImportResult,
} from "../../core/ref/features/accounts/importExistingWalletAccount";
import {
  deriveExistingWalletAccount,
  type ExistingWalletHdDeriveInput,
  type ExistingWalletHdDeriveResult,
} from "../../core/ref/features/accounts/deriveExistingWalletAccount";
import type { OnboardingProvisioningDependencies } from "../../core/ref/features/onboarding/runOnboardingProvisioning";
import type { FresnicaSdkPort } from "../../core/ref/capabilities/ports/FresnicaSdkPort";
import type {
  AccountIdentity,
  GeneratedSigner,
  ProtectedSigner,
} from "../../core/ref/capabilities/ports/fresnicaTypes";
import { securityCodeError } from "../../core/securityPolicy";
import { nshAccountId } from "../security/nshSecurityPorts";
import { createNshMutableAccountRepository } from "./nshAccountRepository";
import type { NetworkId, WalletSummary } from "../../types";

export interface NshProvisioningAdapterDeps {
  readonly getBridge: () => FresnicaBridge;
  readonly getNetwork: () => NetworkId;
  readonly getWallets: () => readonly WalletSummary[];
  readonly getWalletOrder: () => readonly string[];
  readonly commitWalletOrder: (nextOrder: string[]) => void;
  readonly getScopeEpoch: () => number;
  readonly getAuthGeneration: () => number;
  readonly onWalletCommitted: (wallet: WalletSummary, kind: "watch" | "create" | "upgrade") => void;
}

/**
 * Caches one stable AccountSignerRepository and FresnicaSdkPort per network so verbatim
 * `provisionAccount.ts` WeakMap ownership (`protectedProvisions`, `currentMnemonicDraftOwner`,
 * `provisioningObservers`) stays intact across prepare -> refresh -> commit calls.
 */
export function createNshProvisioningAdapter(deps: NshProvisioningAdapterDeps) {
  let idSeq = 1;
  let transientCommitProofJson = "";
  const cachedByNetwork = new Map<NetworkId, OnboardingProvisioningDependencies>();

  const getDepsForNetwork = (networkId: NetworkId): OnboardingProvisioningDependencies => {
    const existing = cachedByNetwork.get(networkId);
    if (existing) return existing;

    const repository: AccountSignerRepository = createNshMutableAccountRepository({
      getBridge: deps.getBridge,
      getNetwork: () => networkId,
      getWallets: deps.getWallets,
      getWalletOrder: deps.getWalletOrder,
      commitWalletOrder: deps.commitWalletOrder,
      getScopeEpoch: deps.getScopeEpoch,
      getAuthGeneration: deps.getAuthGeneration,
      onWalletCommitted: deps.onWalletCommitted,
      consumeCommitProofJson: () => {
        const value = transientCommitProofJson;
        transientCommitProofJson = "";
        return value;
      },
    });

    const unsupported = (): never => {
      throw securityCodeError("nsh-port-method-unsupported");
    };

    const sdk: FresnicaSdkPort = {
      reprotect: unsupported,
      reveal: unsupported,
      prepareEd25519Signing: unsupported,
      applyEd25519Signature: unsupported,
      canUseSystemAuth: async () => false,
      hasSystemAuthDomain: async () => false,
      initializeSystemAuth: unsupported,
      registerSignerSystemAuth: unsupported,
      hasSignerSystemAuth: async () => false,
      removeSignerSystemAuth: unsupported,
      removeSystemAuthDomain: unsupported,
      signMessageWithSystemAuth: unsupported,
      signMessageWithPassphrase: unsupported,
      signWithSystemAuth: unsupported,
      signWithPassphrase: unsupported,

      async parseAccount(address: string): Promise<AccountIdentity> {
        return JSON.parse(deps.getBridge().parseAccount(address)) as AccountIdentity;
      },

      async protectSecret(input): Promise<ProtectedSigner> {
        return JSON.parse(
          deps.getBridge().prepareProtectedSecret(networkId, input.secret, input.appPassphrase),
        ) as ProtectedSigner;
      },

      async protectMnemonic(input): Promise<ProtectedSigner> {
        return JSON.parse(
          deps.getBridge().prepareProtectedMnemonic(
            networkId,
            input.mnemonic,
            input.mnemonicPassphrase,
            input.index,
            input.language ?? "",
            input.appPassphrase,
          ),
        ) as ProtectedSigner;
      },

      async generateMnemonic(input): Promise<GeneratedSigner> {
        return JSON.parse(
          deps.getBridge().prepareGeneratedMnemonic(
            networkId,
            input.language,
            input.strength,
            input.mnemonicPassphrase,
            input.index,
            input.appPassphrase,
          ),
        ) as GeneratedSigner;
      },

      async deriveMnemonicSigner(input): Promise<ProtectedSigner> {
        return JSON.parse(
          deps.getBridge().prepareDerivedMnemonicSigner(
            networkId,
            input.sourceEnvelopeJson,
            input.expectedSourceSignerPublicKey,
            input.index,
            input.appPassphrase,
          ),
        ) as ProtectedSigner;
      },

      async verifyProtectedSignerPassphrase(input): Promise<boolean> {
        return deps.getBridge().verifyProtectedSignerPassphrase(
          networkId,
          input.envelopeJson,
          input.expectedSignerPublicKey,
          input.appPassphrase,
        );
      },
    };

    const bundle: OnboardingProvisioningDependencies = {
      networkId,
      repository,
      sdk,
      createId: () => `nsh-prov-${idSeq++}`,
      now: () => new Date(),
    };
    cachedByNetwork.set(networkId, bundle);
    return bundle;
  };

  const resetCache = (): void => {
    cachedByNetwork.clear();
  };

  const currentDeps = () => getDepsForNetwork(deps.getNetwork());

  return {
    getDepsForNetwork,
    resetCache,

    canUpgradeWatchOnlyWallet(wallet: WalletSummary): boolean {
      const bundle = getDepsForNetwork(wallet.network);
      return canUpgradeWatchOnlyAccount(bundle.repository, {
        id: nshAccountId(wallet),
        address: wallet.address,
        networkId: wallet.network,
      });
    },

    async registerWatchOnly(input: { address: string; label?: string }) {
      const bundle = currentDeps();
      return registerWatchOnlyAccount(bundle, {
        address: input.address,
        networkId: bundle.networkId,
        label: input.label,
      });
    },

    async importExisting(input: ExistingWalletImportInput): Promise<ExistingWalletImportResult> {
      const bundle = currentDeps();
      return importExistingWalletAccount(bundle, input);
    },

    async deriveExisting(input: ExistingWalletHdDeriveInput): Promise<ExistingWalletHdDeriveResult> {
      const bundle = currentDeps();
      return deriveExistingWalletAccount(bundle, input);
    },

    async upgradeWatchOnly(
      wallet: WalletSummary,
      input: Parameters<typeof upgradeWatchOnlyAccount>[2],
      assertCurrent: () => void,
    ): Promise<ProvisionedAccount> {
      const bundle = getDepsForNetwork(wallet.network);
      return upgradeWatchOnlyAccount(
        bundle,
        {
          id: nshAccountId(wallet),
          address: wallet.address,
          networkId: wallet.network,
        },
        input,
        assertCurrent,
      );
    },

    async prepareGeneratedDrafts(
      input: {
        label?: string;
        appPassphrase: string;
        confirmAppPassphrase?: string;
        shortPassphraseRiskAccepted?: boolean;
      },
      assertCurrent: () => void = () => undefined,
    ): Promise<{ networkId: NetworkId; drafts: GeneratedMnemonicDrafts }> {
      const bundle = currentDeps();
      const drafts = await prepareGeneratedMnemonicDrafts(
        bundle,
        {
          networkId: bundle.networkId,
          label: input.label,
          appPassphrase: input.appPassphrase,
          confirmAppPassphrase: input.confirmAppPassphrase,
          shortPassphraseRiskAccepted: input.shortPassphraseRiskAccepted,
        },
        assertCurrent,
      );
      return { networkId: bundle.networkId as NetworkId, drafts };
    },

    async refreshGeneratedDraft(
      networkId: NetworkId,
      draft: GeneratedMnemonicDraft,
      appPassphrase: string,
      assertCurrent: () => void,
    ): Promise<GeneratedMnemonicDraft> {
      const bundle = getDepsForNetwork(networkId);
      return refreshGeneratedMnemonicDraft(bundle, draft, appPassphrase, assertCurrent);
    },

    discardStaged(networkId?: NetworkId): void {
      try {
        deps.getBridge().discardStagedProvisions(networkId ?? "");
      } catch {
        // Best-effort cleanup of in-memory staged handles.
      }
    },

    async commitGeneratedDraft(
      networkId: NetworkId,
      draft: GeneratedMnemonicDraft,
      backupState: "pending" | "confirmed" | "deferred",
      assertCurrent: () => void,
      proof: ReadonlyArray<readonly [number, string]> | null = null,
    ): Promise<ProvisionedAccount> {
      const bundle = getDepsForNetwork(networkId);
      transientCommitProofJson =
        backupState === "confirmed" && proof ? JSON.stringify(proof) : "";
      try {
        return await commitGeneratedMnemonicDraft(bundle, draft, networkId, assertCurrent, backupState);
      } finally {
        transientCommitProofJson = "";
      }
    },
  };
}
