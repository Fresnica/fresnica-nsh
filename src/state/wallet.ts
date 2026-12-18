import { Storage, computed, signal } from "nsh";
import { FresnicaCrypto, FresnicaStore } from "fresnica/native";

let _store: FresnicaStore | null = null;
export function getStore(): FresnicaStore {
  if (!_store) _store = new FresnicaStore();
  return _store;
}
import { fetchAccountSnapshot, fetchOperations, networkPassphrase } from "../horizon";
import { paletteOf } from "../theme";
import type {
  AccountSnapshot,
  ContactRecord,
  DappGrant,
  HorizonOperation,
  NetworkId,
  ParsedAccount,
  SdkVersionInfo,
  SubmissionEntry,
  TabId,
  ThemeMode,
  WalletAccount,
} from "../types";

const PREFS_KEY = "fresnica:prefs:v1";

export const sdkVersion: SdkVersionInfo = JSON.parse(FresnicaCrypto.version()) as SdkVersionInfo;

export const activeTab = signal<TabId>("home");
export const sendMode = signal<boolean>(false);
export const network = signal<NetworkId>("testnet");
export const themeMode = signal<ThemeMode>("light");
export const discreetMode = signal<boolean>(false);
export const palette = computed(() => paletteOf(themeMode()));

export const accounts = signal<WalletAccount[]>([]);
export const selectedAccountId = signal<string | null>(null);
export const selectedAccount = computed(
  () => accounts().find((a) => a.id === selectedAccountId()) ?? accounts()[0] ?? null,
);

export const snapshot = signal<AccountSnapshot | null>(null);
export const operations = signal<HorizonOperation[]>([]);
export const submissions = signal<SubmissionEntry[]>([]);
export const dappGrants = signal<DappGrant[]>([]);
export const contacts = signal<ContactRecord[]>([]);

export const statusBanner = signal<string | null>(null);
export const errorBanner = signal<string | null>(null);
export const lastCreatedMnemonic = signal<{ address: string; phrase: string } | null>(null);

export function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

async function savePrefs(): Promise<void> {
  try {
    await Storage.setItem(
      PREFS_KEY,
      JSON.stringify({
        network: network(),
        themeMode: themeMode(),
        discreetMode: discreetMode(),
      }),
    );
  } catch {
    // Non-fatal in restricted environments
  }
}

export function reloadAccountScopedState(): void {
  const net = network();
  const list = JSON.parse(getStore().listAccounts(net)) as WalletAccount[];
  accounts.set(list);
  const current =
    list.find((a) => a.id === selectedAccountId()) ?? list[0] ?? null;
  selectedAccountId.set(current ? current.id : null);

  if (current) {
    dappGrants.set(
      JSON.parse(getStore().listDappGrants(net, current.id)) as DappGrant[],
    );
    submissions.set(
      JSON.parse(getStore().listSubmissions(net, current.id)) as SubmissionEntry[],
    );
  } else {
    dappGrants.set([]);
    submissions.set([]);
    snapshot.set(null);
    operations.set([]);
  }
}

export async function bootstrapWallet(): Promise<void> {
  try {
    const raw = await Storage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        network?: NetworkId;
        themeMode?: ThemeMode;
        discreetMode?: boolean;
      };
      if (parsed.network === "testnet" || parsed.network === "mainnet") {
        network.set(parsed.network);
      }
      if (parsed.themeMode === "light" || parsed.themeMode === "dark") {
        themeMode.set(parsed.themeMode);
      }
      if (typeof parsed.discreetMode === "boolean") {
        discreetMode.set(parsed.discreetMode);
      }
    }
  } catch {
    // Ignore corrupt pref
  }
  contacts.set(JSON.parse(getStore().listContacts()) as ContactRecord[]);
  reloadAccountScopedState();
}

export function selectAccount(accountId: string): void {
  selectedAccountId.set(accountId);
  sendMode.set(false);
  snapshot.set(null);
  operations.set([]);
  reloadAccountScopedState();
}

export async function setNetwork(next: NetworkId): Promise<void> {
  if (network() === next) return;
  network.set(next);
  selectedAccountId.set(null);
  sendMode.set(false);
  snapshot.set(null);
  operations.set([]);
  errorBanner.set(null);
  statusBanner.set(`Switched to ${next}`);
  reloadAccountScopedState();
  await savePrefs();
}

export async function toggleTheme(): Promise<void> {
  themeMode.set(themeMode() === "light" ? "dark" : "light");
  await savePrefs();
}

export async function toggleDiscreet(): Promise<void> {
  discreetMode.set(!discreetMode());
  await savePrefs();
}

export function addWatchOnlyAccount(addressInput: string, labelInput: string): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const parsed = JSON.parse(FresnicaCrypto.parseAccount(addressInput.trim())) as ParsedAccount;
    const id = `${parsed.address.slice(0, 8)}-${Date.now()}`;
    const saved = JSON.parse(
      getStore().upsertAccount(
        JSON.stringify({
          id,
          network: network(),
          label: labelInput.trim() || "Watch account",
          address: parsed.address,
          kind: parsed.kind,
          protected: false,
          createdAt: Date.now(),
        }),
      ),
    ) as WalletAccount;
    reloadAccountScopedState();
    selectedAccountId.set(saved.id);
    statusBanner.set(`Added watch-only account ${shortAddress(saved.address)}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function createProtectedAccount(labelInput: string, passcode: string): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const res = JSON.parse(FresnicaCrypto.generateWallet(12, passcode)) as {
      phrase: string;
      publicKey: string;
      envelopeJson: string;
    };
    const id = `${res.publicKey.slice(0, 8)}-${Date.now()}`;
    const saved = JSON.parse(
      getStore().upsertAccount(
        JSON.stringify({
          id,
          network: network(),
          label: labelInput.trim() || "Protected wallet",
          address: res.publicKey,
          kind: "classic",
          protected: true,
          envelopeJson: res.envelopeJson,
          createdAt: Date.now(),
        }),
      ),
    ) as WalletAccount;
    lastCreatedMnemonic.set({ address: res.publicKey, phrase: res.phrase });
    reloadAccountScopedState();
    selectedAccountId.set(saved.id);
    statusBanner.set(`Created protected wallet ${shortAddress(saved.address)}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function importSecretAccount(labelInput: string, secret: string, passcode: string): boolean {
  errorBanner.set(null);
  statusBanner.set(null);
  try {
    const res = JSON.parse(FresnicaCrypto.importSecret(secret.trim(), passcode)) as {
      publicKey: string;
      envelopeJson: string;
    };
    const id = `${res.publicKey.slice(0, 8)}-${Date.now()}`;
    const saved = JSON.parse(
      getStore().upsertAccount(
        JSON.stringify({
          id,
          network: network(),
          label: labelInput.trim() || "Imported wallet",
          address: res.publicKey,
          kind: "classic",
          protected: true,
          envelopeJson: res.envelopeJson,
          createdAt: Date.now(),
        }),
      ),
    ) as WalletAccount;
    reloadAccountScopedState();
    selectedAccountId.set(saved.id);
    statusBanner.set(`Imported protected wallet ${shortAddress(saved.address)}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function deleteSelectedAccount(): void {
  const acct = selectedAccount();
  if (!acct) return;
  errorBanner.set(null);
  getStore().removeAccount(network(), acct.id);
  lastCreatedMnemonic.set(null);
  reloadAccountScopedState();
  statusBanner.set(`Removed account ${shortAddress(acct.address)} and cleared scoped grants`);
}

export async function refreshHorizon(): Promise<void> {
  const acct = selectedAccount();
  if (!acct) return;
  errorBanner.set(null);
  const [snapRes, opsRes] = await Promise.all([
    fetchAccountSnapshot(getStore(), network(), acct.id, acct.address),
    fetchOperations(getStore(), network(), acct.id, acct.address),
  ]);
  if (snapRes.snapshot) snapshot.set(snapRes.snapshot);
  operations.set(opsRes.operations);
  if (snapRes.error) errorBanner.set(snapRes.error);
  else statusBanner.set(`Updated balances for ${shortAddress(acct.address)}`);
}

export function signAndJournalMessage(
  messageText: string,
  passcode: string,
  kind = "sep53-message",
): { ok: boolean; signature?: string; error?: string } {
  const acct = selectedAccount();
  if (!acct || !acct.protected || !acct.envelopeJson) {
    return { ok: false, error: "Selected account has no protected signer" };
  }
  if (network() !== "testnet") {
    return { ok: false, error: "Mainnet signing is locked in read-only preview mode" };
  }
  try {
    const valid = FresnicaCrypto.verifyPasscode(acct.envelopeJson, acct.address, passcode);
    if (!valid) {
      return { ok: false, error: "Incorrect passcode" };
    }
    const msgB64 = btoa(messageText);
    const signed = JSON.parse(
      FresnicaCrypto.signMessage(acct.envelopeJson, acct.address, passcode, msgB64),
    ) as { signature: string };
    const txHash = `${kind}-${Date.now()}`;
    getStore().recordSubmission(
      JSON.stringify({
        txHash,
        network: network(),
        accountId: acct.id,
        kind,
        status: "signed-local",
        summary: `${kind}: ${messageText.slice(0, 40)}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    reloadAccountScopedState();
    return { ok: true, signature: signed.signature };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function signTransactionXdrPreview(
  txXdrB64: string,
  passcode: string,
): { ok: boolean; signedXdr?: string; error?: string } {
  const acct = selectedAccount();
  if (!acct || !acct.protected || !acct.envelopeJson) {
    return { ok: false, error: "Selected account has no protected signer" };
  }
  if (network() !== "testnet") {
    return { ok: false, error: "Mainnet transaction signing is locked in read-only preview mode" };
  }
  try {
    const signed = JSON.parse(
      FresnicaCrypto.signTransactionXdr(
        acct.envelopeJson,
        acct.address,
        passcode,
        txXdrB64,
        networkPassphrase(network()),
      ),
    ) as { signedXdr: string };
    getStore().recordSubmission(
      JSON.stringify({
        txHash: `xdr-${Date.now()}`,
        network: network(),
        accountId: acct.id,
        kind: "transaction-xdr",
        status: "signed-local",
        summary: `Signed Testnet XDR (${txXdrB64.length} chars)`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    reloadAccountScopedState();
    return { ok: true, signedXdr: signed.signedXdr };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function grantDapp(originInput: string): boolean {
  const acct = selectedAccount();
  if (!acct) {
    errorBanner.set("Select or create an account before granting dApp access");
    return false;
  }
  errorBanner.set(null);
  try {
    getStore().grantDappOrigin(
      network(),
      acct.id,
      originInput,
      JSON.stringify(["getPublicKey", "signMessage"]),
    );
    reloadAccountScopedState();
    statusBanner.set(`Granted ${originInput} to ${shortAddress(acct.address)}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function revokeDapp(origin: string): void {
  const acct = selectedAccount();
  if (!acct) return;
  getStore().revokeDappOrigin(network(), acct.id, origin);
  reloadAccountScopedState();
  statusBanner.set(`Revoked ${origin}`);
}

export function addContact(name: string, addressInput: string, memoValue: string): boolean {
  errorBanner.set(null);
  try {
    const parsed = JSON.parse(FresnicaCrypto.parseAccount(addressInput.trim())) as ParsedAccount;
    const contact: ContactRecord = {
      id: `c-${Date.now()}`,
      name: name.trim(),
      address: parsed.address,
      memoType: memoValue.trim() ? "text" : null,
      memoValue: memoValue.trim() || null,
      network: network(),
    };
    getStore().upsertContact(JSON.stringify(contact));
    contacts.set(JSON.parse(getStore().listContacts()) as ContactRecord[]);
    statusBanner.set(`Saved contact ${contact.name}`);
    return true;
  } catch (err) {
    errorBanner.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function removeContact(id: string): void {
  getStore().removeContact(id);
  contacts.set(JSON.parse(getStore().listContacts()) as ContactRecord[]);
  statusBanner.set("Removed contact");
}
