import { Clipboard, Text, View, signal } from "nsh";
import {
  appTheme,
  attachWalletMnemonic,
  attachWalletSecret,
  deriveHdWallet,
  detachWalletSigner,
  enrollWalletBiometrics,
  isWalletBiometricEnrolled,
  removeSelectedWallet,
  reprotectWalletPasscode,
  revealWalletBackup,
  revokeWalletBiometrics,
  selectedWallet,
  shortAddress,
  statusBanner,
} from "../state/wallet";
import type { RevealedBackup } from "../types";
import {
  AccountAvatar,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SelectableChip,
  SubpageHeader,
} from "../ui/components";

type SheetAction =
  | "reveal"
  | "reprotect"
  | "biometrics"
  | "hd"
  | "attach"
  | "detach"
  | "delete"
  | null;

export function AccountDetailsScreen(props: { onBack: () => void }) {
  const activeSheet = signal<SheetAction>(null);
  const attachMode = signal<"secret" | "phrase">("secret");
  const attachMaterial = signal("");
  const attachPasscode = signal("");
  const detachPasscode = signal("");
  const revealPasscode = signal("");
  const revealed = signal<RevealedBackup | null>(null);
  const curPasscode = signal("");
  const newPasscode = signal("");
  const bioPasscode = signal("");
  const hdName = signal("");
  const hdIndex = signal("1");
  const hdPasscode = signal("");
  const detailMsg = signal<string | null>(null);
  const detailErr = signal<string | null>(null);

  const openSheet = (action: SheetAction) => {
    detailErr.set(null);
    detailMsg.set(null);
    activeSheet.set(action);
  };

  const closeSheet = () => {
    activeSheet.set(null);
    revealed.set(null);
    revealPasscode.set("");
    curPasscode.set("");
    newPasscode.set("");
    bioPasscode.set("");
    hdPasscode.set("");
    attachPasscode.set("");
    detachPasscode.set("");
  };

  const handleReveal = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      revealed.set(revealWalletBackup(revealPasscode()));
      revealPasscode.set("");
    } catch (err) {
      revealPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleReprotect = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      const wasBio = isWalletBiometricEnrolled();
      reprotectWalletPasscode(curPasscode(), newPasscode());
      curPasscode.set("");
      newPasscode.set("");
      detailMsg.set(
        wasBio
          ? "Passcode updated in WalletStorage (biometric signing preserved)"
          : "Passcode updated in WalletStorage",
      );
      activeSheet.set(null);
    } catch (err) {
      curPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEnrollBio = async () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      await enrollWalletBiometrics(bioPasscode());
      bioPasscode.set("");
      detailMsg.set("Biometric signing enabled (stored in SecureStorage)");
    } catch (err) {
      bioPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeBio = async () => {
    detailErr.set(null);
    detailMsg.set(null);
    await revokeWalletBiometrics();
    detailMsg.set("Biometric signing disabled");
  };

  const handleDeriveHd = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      const idx = Number.parseInt(hdIndex().trim(), 10);
      if (!Number.isFinite(idx) || idx < 1 || idx > 1000) {
        throw new Error("Derivation index must be between 1 and 1000");
      }
      const derived = deriveHdWallet(hdName(), idx, hdPasscode());
      hdName.set("");
      hdPasscode.set("");
      detailMsg.set(`Derived ${derived.name} (${shortAddress(derived.address)})`);
      activeSheet.set(null);
    } catch (err) {
      hdPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAttach = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      if (attachMode() === "secret") {
        attachWalletSecret(attachMaterial(), attachPasscode());
      } else {
        attachWalletMnemonic(attachMaterial(), attachPasscode());
      }
      attachMaterial.set("");
      attachPasscode.set("");
      detailMsg.set("Signer attached (Protected signer)");
      activeSheet.set(null);
    } catch (err) {
      attachPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDetach = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      detachWalletSigner(detachPasscode());
      detachPasscode.set("");
      detailMsg.set("Signer detached (watch-only)");
      activeSheet.set(null);
    } catch (err) {
      detachPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemove = () => {
    closeSheet();
    removeSelectedWallet();
    props.onBack();
  };

  return (
    <View style={{ gap: 14 }}>
      <SubpageHeader title="Account Details" onBack={props.onBack} />

      <If when={detailMsg()}>
        {(msg) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.incoming, fontSize: 12 }}>{msg()}</Text>
          </FresnicaCard>
        )}
      </If>
      <If when={detailErr()}>
        {(err) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.negative, fontSize: 12 }}>{err()}</Text>
          </FresnicaCard>
        )}
      </If>

      <If when={selectedWallet()}>
        {(w) => (
          <View style={{ gap: 14 }}>
            <FresnicaCard gap={10}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <AccountAvatar address={w().address} size={44} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ ...appTheme().typography.sectionTitle, color: appTheme().colors.textPrimary }}>
                    {w().name}
                  </Text>
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {w().protected ? "Protected signer" : "Watch-only"}
                  </Text>
                </View>
                <FresnicaButton
                  label="Copy"
                  variant="secondary"
                  compact={true}
                  onPress={() => {
                    void Clipboard.writeText(w().address);
                    statusBanner.set(`Copied ${shortAddress(w().address)}`);
                  }}
                />
              </View>
              <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                {w().address}
              </Text>
            </FresnicaCard>

            <If
              when={w().protected}
              else={
                <FresnicaCard gap={2}>
                  <ListRow
                    title="Attach Signing Key"
                    subtitle="Upgrade watch-only account to protected signer"
                    chevron={true}
                    onPress={() => openSheet("attach")}
                  />
                </FresnicaCard>
              }
            >
              <FresnicaCard gap={2}>
                <ListRow
                  title="Reveal Recovery Material"
                  subtitle="View 12-word phrase or secret key"
                  chevron={true}
                  onPress={() => openSheet("reveal")}
                />
                <ListRow
                  title="Change Wallet Passcode"
                  subtitle="Re-encrypt keystore (preserves biometrics)"
                  chevron={true}
                  onPress={() => openSheet("reprotect")}
                />
                <ListRow
                  title="Biometric Signing"
                  subtitle={isWalletBiometricEnrolled(w().name) ? "Biometric signing enrolled" : "Not enrolled"}
                  chevron={true}
                  onPress={() => openSheet("biometrics")}
                />
                <ListRow
                  title="Derive HD Sub-Account"
                  subtitle="m/44'/148'/{index}'"
                  chevron={true}
                  onPress={() => openSheet("hd")}
                />
                <ListRow
                  title="Detach Signing Key"
                  subtitle="Convert to watch-only (erase local key)"
                  chevron={true}
                  onPress={() => openSheet("detach")}
                />
              </FresnicaCard>
            </If>

            <FresnicaCard gap={2}>
              <ListRow
                title="Remove wallet"
                subtitle="Deletes WalletRecord & redb dApp grants"
                chevron={true}
                onPress={() => openSheet("delete")}
              />
            </FresnicaCard>

            {/* Focused Action Sheets */}
            <BottomSheet open={activeSheet() === "reveal"} title="Reveal Recovery Material" onClose={closeSheet}>
              <If
                when={revealed()}
                else={
                  <View style={{ gap: 10 }}>
                    <FieldInput label="Reveal passcode" placeholder="Enter wallet passcode" value={revealPasscode()} masked={true} onChange={(v) => revealPasscode.set(v)} />
                    <FresnicaButton label="Reveal backup" onPress={handleReveal} />
                  </View>
                }
              >
                {(rev) => (
                  <View style={{ gap: 10 }}>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.warning }}>
                      {rev().kind === "mnemonic" ? "12-word Recovery Phrase" : "Stellar Secret Seed"}
                    </Text>
                    <Text style={{ fontSize: 13, color: appTheme().colors.textPrimary }}>
                      {rev().mnemonic ?? rev().secret ?? ""}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <FresnicaButton
                        label="Copy backup"
                        variant="secondary"
                        compact={true}
                        onPress={() => {
                          void Clipboard.writeText(rev().mnemonic ?? rev().secret ?? "");
                          statusBanner.set("Copied recovery material");
                        }}
                      />
                      <FresnicaButton label="Hide backup" variant="ghost" compact={true} onPress={() => revealed.set(null)} />
                    </View>
                  </View>
                )}
              </If>
            </BottomSheet>

            <BottomSheet open={activeSheet() === "reprotect"} title="Change Wallet Passcode" onClose={closeSheet}>
              <FieldInput label="Current passcode" placeholder="Enter current passcode" value={curPasscode()} masked={true} onChange={(v) => curPasscode.set(v)} />
              <FieldInput label="New passcode" placeholder="Enter new passcode" value={newPasscode()} masked={true} onChange={(v) => newPasscode.set(v)} />
              <FresnicaButton label="Update passcode" onPress={handleReprotect} />
            </BottomSheet>

            <BottomSheet open={activeSheet() === "biometrics"} title="Biometric Signing" onClose={closeSheet}>
              <If
                when={isWalletBiometricEnrolled(w().name)}
                else={
                  <View style={{ gap: 10 }}>
                    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                      Stores a system_auth unlock key in AndroidKeyStore / Keychain via nsh-secure-storage.
                    </Text>
                    <FieldInput label="Biometric enroll passcode" placeholder="Enter wallet passcode" value={bioPasscode()} masked={true} onChange={(v) => bioPasscode.set(v)} />
                    <FresnicaButton label="Enroll Biometric Signing" onPress={() => void handleEnrollBio()} />
                  </View>
                }
              >
                <View style={{ gap: 10 }}>
                  <Text style={{ fontSize: 12, color: appTheme().colors.incoming, fontWeight: "600" }}>
                    Biometric signing enrolled
                  </Text>
                  <FresnicaButton label="Disable Biometric Signing" variant="danger" onPress={() => void handleRevokeBio()} />
                </View>
              </If>
            </BottomSheet>

            <BottomSheet open={activeSheet() === "hd"} title="Derive HD Sub-Account" onClose={closeSheet}>
              <FieldInput label="Derived wallet name" placeholder="Sub-Account 1" value={hdName()} onChange={(v) => hdName.set(v)} />
              <FieldInput label="Derivation index" placeholder="1" value={hdIndex()} onChange={(v) => hdIndex.set(v)} />
              <FieldInput label="Source passcode" placeholder="Confirm wallet passcode" value={hdPasscode()} masked={true} onChange={(v) => hdPasscode.set(v)} />
              <FresnicaButton label="Derive HD account" onPress={handleDeriveHd} />
            </BottomSheet>

            <BottomSheet open={activeSheet() === "attach"} title="Attach Signing Key" onClose={closeSheet}>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <SelectableChip label="Secret (S...)" selected={attachMode() === "secret"} onPress={() => attachMode.set("secret")} />
                <SelectableChip label="Recovery phrase" selected={attachMode() === "phrase"} onPress={() => attachMode.set("phrase")} />
              </View>
              <FieldInput
                label={attachMode() === "secret" ? "Secret seed (S...)" : "Recovery phrase"}
                placeholder={attachMode() === "secret" ? "S..." : "12 or 24 words"}
                value={attachMaterial()}
                masked={true}
                onChange={(v) => attachMaterial.set(v)}
              />
              <FieldInput label="New passcode" placeholder="Encrypt signing key" value={attachPasscode()} masked={true} onChange={(v) => attachPasscode.set(v)} />
              <FresnicaButton label="Attach signer" onPress={handleAttach} />
            </BottomSheet>

            <BottomSheet open={activeSheet() === "detach"} title="Detach Signing Key" onClose={closeSheet}>
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                Keeps the public address as watch-only while erasing the encrypted local signing envelope.
              </Text>
              <FieldInput label="Detach passcode" placeholder="Confirm wallet passcode" value={detachPasscode()} masked={true} onChange={(v) => detachPasscode.set(v)} />
              <FresnicaButton label="Detach signer (Watch-only)" variant="danger" onPress={handleDetach} />
            </BottomSheet>

            <BottomSheet open={activeSheet() === "delete"} title="Remove Wallet" onClose={closeSheet}>
              <SectionTitle
                title={`Remove ${w().name}?`}
                subtitle="Removes WalletRecord and atomically clears its redb dApp grants and cache."
              />
              <FresnicaButton label="Confirm remove wallet" variant="danger" onPress={handleRemove} />
            </BottomSheet>
          </View>
        )}
      </If>
    </View>
  );
}
