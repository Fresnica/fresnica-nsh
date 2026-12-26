import type { FresnicaBridge } from "fresnica/native";
import type { LocalAuth } from "nsh-biometrics";
import type { AccountSignerRepository } from "../../core/ref/capabilities/account/AccountSignerRepository";
import type { AccountRecord } from "../../core/ref/capabilities/account/types";
import type { FresnicaSdkPort } from "../../core/ref/capabilities/ports/FresnicaSdkPort";
import type { SessionAuthenticationPort } from "../../core/ref/capabilities/ports/SessionAuthenticationPort";
import type { SignerRecord } from "../../core/ref/capabilities/signer/types";
import { securityCodeError } from "../../core/securityPolicy";
import type { NetworkId, RevealedBackup, WalletSummary } from "../../types";

export type PortLocalAuthLike = Pick<
  LocalAuth,
  "isDeviceSupported" | "canCheckBiometrics" | "authenticate" | "stopAuthentication"
>;

function epochDate(): Date {
  return new Date(0);
}

export function nshAccountId(w: Pick<WalletSummary, "network" | "name" | "address">): string {
  return `${w.network}:${w.name}:${w.address}`;
}

export function nshEnvelopeKey(w: Pick<WalletSummary, "name" | "address" | "network">): string {
  return `${w.name}:${w.address}:${w.network}`;
}

function toAccountRecord(w: WalletSummary, index: number): AccountRecord {
  const now = epochDate();
  return {
    id: nshAccountId(w),
    address: w.address,
    identityKind: "classic",
    networkId: w.network,
    label: w.label ?? w.name,
    sortOrder: index,
    hidden: Boolean(w.hidden),
    createdAt: now,
    updatedAt: now,
  };
}

function toSignerRecord(w: WalletSummary): SignerRecord | null {
  if (!w.protected) return null;
  const now = epochDate();
  return {
    id: nshAccountId(w),
    publicKey: w.address,
    kind: "protected-software",
    envelopeJson: nshEnvelopeKey(w),
    envelopeRevision: nshEnvelopeKey(w),
    recoveryKind: "mnemonic",
    // Persisted wallets in WalletSummary[] are saved (not unsaved in-memory mnemonic drafts).
    backupState: w.backupPending ? "deferred" : "confirmed",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Thin read-only AccountSignerRepository adapter over NSH reactive WalletSummary[].
 * Native Rust WalletStorage remains the sole writer for account/signer persistence.
 */
export function createNshAccountSignerRepository(deps: {
  readonly getWallets: () => readonly WalletSummary[];
  readonly getNetwork: () => NetworkId;
}): AccountSignerRepository {
  const readonlyErr = (): never => {
    throw securityCodeError("nsh-native-repository-readonly");
  };

  const listAccounts = (): AccountRecord[] =>
    deps
      .getWallets()
      .filter((w) => w.network === deps.getNetwork())
      .map(toAccountRecord);

  const listSigners = (): SignerRecord[] =>
    deps
      .getWallets()
      .filter((w) => w.network === deps.getNetwork())
      .map(toSignerRecord)
      .filter((s): s is SignerRecord => s !== null);

  const listSignersForAccount = (accountId: string): SignerRecord[] =>
    listSigners().filter((s) => s.id === accountId);

  return {
    createAccount: readonlyErr,
    createSigner: readonlyErr,
    createAccountWithSigner: readonlyErr,
    upgradeWatchOnlyAccountWithSigner: readonlyErr,
    attachSigner: readonlyErr,
    detachSigner: readonlyErr,
    removeUniqueAccountSigner: readonlyErr,
    deleteAccount: readonlyErr,
    discardPendingMnemonicDraft: readonlyErr,
    setAccountLabel: readonlyErr,
    setAccountHidden: readonlyErr,
    setAccountSortOrders: readonlyErr,
    setSignerBackupState: readonlyErr,
    getAccount: (accountId) => listAccounts().find((a) => a.id === accountId),
    getSigner: (signerId) => listSigners().find((s) => s.id === signerId),
    listAccounts,
    listSigners,
    listSignersForAccount,
    isWatchOnly: (accountId) => listSignersForAccount(accountId).length === 0,
  };
}

/**
 * Thin FresnicaSdkPort adapter over NSH FresnicaBridge + LocalAuth.
 * Supplies the verification/enrollment/reveal surface consumed by verbatim
 * ref-mobile capabilities/application-security/*.ts modules.
 */
export function createNshSecuritySdkPort(deps: {
  readonly getBridge: () => FresnicaBridge;
  readonly getNetwork: () => NetworkId;
  readonly getWallets: () => readonly WalletSummary[];
  readonly getLocalAuth?: () => PortLocalAuthLike;
  readonly getBiometricTxSigningEnabled?: () => boolean;
  readonly isWalletEnrolled?: (walletName: string) => boolean;
}): FresnicaSdkPort {
  const unsupported = (): never => {
    throw securityCodeError("nsh-port-method-unsupported");
  };

  const findByEnvelopeOrKey = (envelopeJson: string, publicKey: string): WalletSummary | undefined =>
    deps
      .getWallets()
      .find(
        (w) =>
          w.network === deps.getNetwork() &&
          w.protected &&
          (nshEnvelopeKey(w) === envelopeJson || w.address === publicKey),
      );

  return {
    parseAccount: unsupported,
    protectSecret: unsupported,
    protectMnemonic: unsupported,
    generateMnemonic: unsupported,
    deriveMnemonicSigner: unsupported,
    reprotect: unsupported,
    prepareEd25519Signing: unsupported,
    applyEd25519Signature: unsupported,
    initializeSystemAuth: unsupported,
    registerSignerSystemAuth: unsupported,
    removeSignerSystemAuth: unsupported,
    removeSystemAuthDomain: unsupported,
    signMessageWithSystemAuth: unsupported,
    signMessageWithPassphrase: unsupported,
    signWithSystemAuth: unsupported,
    signWithPassphrase: unsupported,

    async verifyProtectedSignerPassphrase(input) {
      if (!input.appPassphrase) return false;
      return deps.getBridge().verifyAppPassphrase(input.appPassphrase) === true;
    },

    async canUseSystemAuth() {
      if (!deps.getLocalAuth) return false;
      return (await deps.getLocalAuth().canCheckBiometrics()) === true;
    },

    async hasSystemAuthDomain() {
      return deps.getBiometricTxSigningEnabled?.() === true;
    },

    async hasSignerSystemAuth(envelopeJson, expectedSignerPublicKey) {
      const w = findByEnvelopeOrKey(envelopeJson, expectedSignerPublicKey);
      if (!w || !deps.isWalletEnrolled) return false;
      return deps.isWalletEnrolled(w.name) === true;
    },

    async reveal(input) {
      const w = findByEnvelopeOrKey(input.envelopeJson, input.expectedSignerPublicKey);
      if (!w) throw securityCodeError("recovery-unavailable");
      const raw = deps.getBridge().revealWalletBackup(w.network, w.name, input.freshAppPassphrase);
      const parsed = JSON.parse(raw) as RevealedBackup;
      if (parsed.kind === "secret") {
        return { kind: "secret", secret: parsed.secret ?? "" };
      }
      return {
        kind: "mnemonic",
        mnemonic: parsed.mnemonic ?? "",
        ...(parsed.mnemonicPassphrase ? { mnemonicPassphrase: parsed.mnemonicPassphrase } : {}),
        ...(parsed.index !== undefined ? { index: parsed.index } : {}),
        ...(parsed.language ? { language: parsed.language } : {}),
      };
    },
  };
}

/**
 * Thin SessionAuthenticationPort adapter over nsh-biometrics LocalAuth.
 */
export function createNshSessionAuthenticationPort(
  getLocalAuth: () => PortLocalAuthLike,
): SessionAuthenticationPort {
  return {
    canAuthenticate: () => getLocalAuth().canCheckBiometrics(),
    authenticate: (reason, cancelLabel) =>
      getLocalAuth().authenticate({
        localizedReason: reason,
        options: {
          biometricOnly: true,
          biometricStrength: "strong",
          cancelTitle: cancelLabel,
          negativeButton: cancelLabel,
        },
      }),
    cancel: () => {
      void getLocalAuth().stopAuthentication().catch(() => undefined);
    },
  };
}
