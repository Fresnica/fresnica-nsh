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

export function resolveNshRecoveryKind(
  walletType: WalletSummary["walletType"] | string | undefined,
): "mnemonic" | "secret" | null {
  if (walletType === "mnemonic") return "mnemonic";
  if (walletType === "secret") return "secret";
  return null;
}

function readSlotFingerprint(
  getBridge: () => FresnicaBridge,
  w: Pick<WalletSummary, "network" | "name">,
): string | null {
  try {
    const slot = getBridge().systemAuthSlotId(w.network, w.name);
    return typeof slot === "string" && slot.length > 0 ? slot : null;
  } catch {
    return null;
  }
}

export function nshEnvelopeIdentity(
  w: Pick<WalletSummary, "name" | "address" | "network">,
  slotId: string,
): string {
  return `${w.name}:${w.address}:${w.network}:${slotId}`;
}

export function nshEnvelopeRevision(
  w: Pick<WalletSummary, "name" | "address" | "network">,
  slotId: string,
  scopeEpoch: number,
  authGeneration: number,
): string {
  return `${w.name}:${w.address}:${w.network}:${slotId}:ep${scopeEpoch}:gen${authGeneration}`;
}

function toAccountRecord(w: WalletSummary, index: number): AccountRecord {
  const now = epochDate();
  return {
    id: nshAccountId(w),
    address: w.address,
    identityKind: w.address.startsWith("C") ? "contract" : "classic",
    networkId: w.network,
    label: w.label ?? w.name,
    sortOrder: index,
    hidden: Boolean(w.hidden),
    createdAt: now,
    updatedAt: now,
  };
}

function toSignerRecord(
  w: WalletSummary,
  getBridge: () => FresnicaBridge,
  scopeEpoch: number,
  authGeneration: number,
): SignerRecord | null {
  if (!w.protected) return null;
  const recoveryKind = resolveNshRecoveryKind(w.walletType);
  if (recoveryKind === null) return null;
  const slotId = readSlotFingerprint(getBridge, w);
  if (!slotId) return null;
  const now = epochDate();
  return {
    id: nshAccountId(w),
    publicKey: w.address,
    kind: "protected-software",
    envelopeJson: nshEnvelopeIdentity(w, slotId),
    envelopeRevision: nshEnvelopeRevision(w, slotId, scopeEpoch, authGeneration),
    recoveryKind,
    // Never treat unknown/undefined backupPending on a mnemonic wallet as confirmed;
    // secret-key signers do not require mnemonic backup confirmation.
    backupState:
      w.backupPending === true
        ? "deferred"
        : recoveryKind === "mnemonic"
          ? w.backupPending === false
            ? "confirmed"
            : "deferred"
          : "not-required",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Thin read-only AccountSignerRepository adapter over NSH reactive WalletSummary[].
 * Native Rust WalletStorage remains the sole writer for account/signer persistence.
 * Binds non-secret Rust slot content fingerprint together with monotonic scopeEpoch,
 * authGeneration, and exact wallet identity; rejects unknown walletType values.
 */
export function createNshAccountSignerRepository(deps: {
  readonly getWallets: () => readonly WalletSummary[];
  readonly getNetwork: () => NetworkId;
  readonly getBridge: () => FresnicaBridge;
  readonly getScopeEpoch?: () => number;
  readonly getAuthGeneration?: () => number;
}): AccountSignerRepository {
  const readonlyErr = (): never => {
    throw securityCodeError("nsh-native-repository-readonly");
  };

  const listAccounts = (): AccountRecord[] =>
    deps
      .getWallets()
      .filter((w) => w.network === deps.getNetwork())
      .map(toAccountRecord);

  const listSigners = (): SignerRecord[] => {
    const scopeEpoch = deps.getScopeEpoch ? deps.getScopeEpoch() : 0;
    const authGeneration = deps.getAuthGeneration ? deps.getAuthGeneration() : 0;
    return deps
      .getWallets()
      .filter((w) => w.network === deps.getNetwork())
      .map((w) => toSignerRecord(w, deps.getBridge, scopeEpoch, authGeneration))
      .filter((s): s is SignerRecord => s !== null);
  };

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

  const findByEnvelopeAndKey = (
    envelopeJson: string,
    publicKey: string,
  ): { wallet: WalletSummary; recoveryKind: "mnemonic" | "secret" } | undefined => {
    for (const w of deps.getWallets()) {
      if (w.network !== deps.getNetwork() || !w.protected) continue;
      const recoveryKind = resolveNshRecoveryKind(w.walletType);
      if (!recoveryKind) continue;
      if (w.address !== publicKey) continue;
      const slotId = readSlotFingerprint(deps.getBridge, w);
      if (!slotId) continue;
      if (nshEnvelopeIdentity(w, slotId) !== envelopeJson) continue;
      return { wallet: w, recoveryKind };
    }
    return undefined;
  };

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
      const match = findByEnvelopeAndKey(envelopeJson, expectedSignerPublicKey);
      if (!match || !deps.isWalletEnrolled) return false;
      return deps.isWalletEnrolled(match.wallet.name) === true;
    },

    async reveal(input) {
      const match = findByEnvelopeAndKey(input.envelopeJson, input.expectedSignerPublicKey);
      if (!match) throw securityCodeError("recovery-unavailable");
      const raw = deps.getBridge().revealWalletBackup(
        match.wallet.network,
        match.wallet.name,
        input.freshAppPassphrase,
      );
      const parsed = JSON.parse(raw) as RevealedBackup;
      if (parsed.kind !== match.recoveryKind) {
        throw securityCodeError("unknown-wallet-type");
      }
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
