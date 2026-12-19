import { Clipboard, Text, View, signal } from "nsh";
import {
  accountDetailsMode,
  appTheme,
  attachWalletMnemonic,
  attachWalletSecret,
  balanceSnapshot,
  deriveHdWallet,
  detachWalletSigner,
  enrollWalletBiometrics,
  isWalletBiometricEnrolled,
  revokeWalletBiometrics,
  removeSelectedWallet,
  reprotectWalletPasscode,
  revealWalletBackup,
  selectedWallet,
  shortAddress,
  statusBanner,
} from "../state/wallet";
import type { RevealedBackup } from "../types";
import {
  AccountAvatar,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  Header,
  ListRow,
  SectionTitle,
  SegmentedControl,
} from "../ui/components";

export function AccountDetailsScreen() {
  const revealPasscode = signal("");
  const revealed = signal<RevealedBackup | null>(null);

  const curPasscode = signal("");
  const newPasscode = signal("");

  const attachKind = signal<"phrase" | "secret">("phrase");
  const attachMaterial = signal("");
  const attachPasscode = signal("");

  const detachPasscode = signal("");
  const hdName = signal("");
  const hdIndex = signal("1");
  const hdPasscode = signal("");
  const bioPasscode = signal("");
  const detailMsg = signal<string | null>(null);
  const detailErr = signal<string | null>(null);

  const handleReveal = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      const res = revealWalletBackup(revealPasscode());
      revealed.set(res);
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
      reprotectWalletPasscode(curPasscode(), newPasscode());
      curPasscode.set("");
      newPasscode.set("");
      detailMsg.set("Passcode updated in WalletStorage");
    } catch (err) {
      curPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAttach = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      if (attachKind() === "phrase") {
        attachWalletMnemonic(attachMaterial(), attachPasscode());
      } else {
        attachWalletSecret(attachMaterial(), attachPasscode());
      }
      attachMaterial.set("");
      attachPasscode.set("");
      detailMsg.set("Wallet upgraded to Protected signer");
    } catch (err) {
      attachPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeriveHd = () => {
    detailErr.set(null);
    detailMsg.set(null);
    const idx = parseInt(hdIndex().trim() || "1", 10);
    if (!Number.isFinite(idx) || idx < 0) {
      detailErr.set("Derivation index must be a non-negative integer");
      return;
    }
    try {
      const derived = deriveHdWallet(hdName(), idx, hdPasscode());
      hdName.set("");
      hdPasscode.set("");
      detailMsg.set(`Derived ${derived.name} (${shortAddress(derived.address)})`);
    } catch (err) {
      hdPasscode.set("");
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

  const handleDetach = () => {
    detailErr.set(null);
    detailMsg.set(null);
    try {
      detachWalletSigner(detachPasscode());
      detachPasscode.set("");
      revealed.set(null);
      detailMsg.set("Signer detached (watch-only)");
    } catch (err) {
      detachPasscode.set("");
      detailErr.set(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <Header
        eyebrow="Wallet Identity"
        title="Account Details"
        subtitle={
          selectedWallet()
            ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
            : "No wallet selected"
        }
        leading={
          <FresnicaButton
            label="Back"
            variant="ghost"
            compact={true}
            onPress={() => accountDetailsMode.set(false)}
          />
        }
      />

      <If when={selectedWallet()}>
        {(w) => (
          <View style={{ gap: 14 }}>
            <FresnicaCard gap={10}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <AccountAvatar address={w().address} size={46} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ ...appTheme().typography.sectionTitle, color: appTheme().colors.textPrimary }}>
                    {w().name}
                  </Text>
                  <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                    {`Type: ${w().walletType} · ${w().protected ? "Protected signer" : "Watch-only"}`}
                  </Text>
                </View>
              </View>
              <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>
                {w().address}
              </Text>
              <FresnicaButton
                label="Copy full address"
                variant="secondary"
                compact={true}
                onPress={() => {
                  void Clipboard.writeText(w().address);
                  statusBanner.set(`Copied ${shortAddress(w().address)}`);
                }}
              />

              <If when={balanceSnapshot()?.thresholds}>
                {(th) => (
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {`Thresholds (L/M/H): ${th().low} / ${th().medium} / ${th().high}`}
                  </Text>
                )}
              </If>

              <If when={(balanceSnapshot()?.signers?.length ?? 0) > 0}>
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                    Ledger Signers
                  </Text>
                  <Each of={balanceSnapshot()!.signers!} key={(s) => s.key}>
                    {(s) => (
                      <ListRow
                        title={shortAddress(s().key)}
                        subtitle={s().kind}
                        trailingText={`weight ${s().weight}`}
                      />
                    )}
                  </Each>
                </View>
              </If>
            </FresnicaCard>

            <If when={detailErr()}>
              {(err) => (
                <FresnicaCard>
                  <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
                </FresnicaCard>
              )}
            </If>

            <If when={detailMsg()}>
              {(msg) => (
                <FresnicaCard>
                  <Text style={{ fontSize: 12, color: appTheme().colors.positive }}>{msg()}</Text>
                </FresnicaCard>
              )}
            </If>

            <If when={w().protected}>
              <View style={{ gap: 14 }}>
                <FresnicaCard gap={10}>
                  <SectionTitle
                    eyebrow="Recovery Backup"
                    title="Reveal Recovery Material"
                    subtitle="Verify current passcode via fresnica-client reveal_record"
                  />
                  <FieldInput
                    label="Reveal passcode"
                    placeholder="Enter wallet passcode"
                    value={revealPasscode()}
                    masked={true}
                    onChange={(v) => revealPasscode.set(v)}
                  />
                  <FresnicaButton label="Reveal backup" variant="secondary" onPress={handleReveal} />

                  <If when={revealed()}>
                    {(rev) => (
                      <View
                        style={{
                          padding: 12,
                          borderRadius: appTheme().radii.md,
                          backgroundColor: appTheme().colors.warningMuted,
                          gap: 8,
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                          {rev().kind === "mnemonic"
                            ? `12-word Recovery Phrase (${rev().language ?? "english"})`
                            : "Stellar Secret Key"}
                        </Text>
                        <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.warning }}>
                          {rev().mnemonic ?? rev().secret ?? ""}
                        </Text>
                        <View style={{ flexDirection: "row", gap: 8 }}>
                          <FresnicaButton
                            label="Copy backup"
                            variant="secondary"
                            compact={true}
                            onPress={() => {
                              void Clipboard.writeText(rev().mnemonic ?? rev().secret ?? "");
                              statusBanner.set("Copied recovery backup");
                            }}
                          />
                          <FresnicaButton
                            label="Hide backup"
                            variant="ghost"
                            compact={true}
                            onPress={() => revealed.set(null)}
                          />
                        </View>
                      </View>
                    )}
                  </If>
                </FresnicaCard>

                <FresnicaCard gap={10}>
                  <SectionTitle
                    eyebrow="Security"
                    title="Change Passphrase"
                    subtitle="Re-encrypt envelope using FresnicaSdk::reprotect"
                  />
                  <FieldInput
                    label="Current passcode"
                    placeholder="Enter current passcode"
                    value={curPasscode()}
                    masked={true}
                    onChange={(v) => curPasscode.set(v)}
                  />
                  <FieldInput
                    label="New passcode"
                    placeholder="At least 4 characters"
                    value={newPasscode()}
                    masked={true}
                    onChange={(v) => newPasscode.set(v)}
                  />
                  <FresnicaButton label="Update passcode" onPress={handleReprotect} />
                </FresnicaCard>

                <FresnicaCard gap={10}>
                  <SectionTitle
                    eyebrow="nsh-biometrics · nsh-secure-storage"
                    title="Biometric Signing"
                    subtitle={
                      isWalletBiometricEnrolled(w().name)
                        ? "Enrolled in Keystore/Keychain (fresnica-client system_auth)"
                        : "Store derived unlock key in OS SecureStorage for biometric authorization"
                    }
                  />
                  <If
                    when={isWalletBiometricEnrolled(w().name)}
                    else={
                      <View style={{ gap: 8 }}>
                        <FieldInput
                          label="Biometric enroll passcode"
                          placeholder="Confirm wallet passcode"
                          value={bioPasscode()}
                          masked={true}
                          onChange={(v) => bioPasscode.set(v)}
                        />
                        <FresnicaButton
                          label="Enroll Biometric Signing"
                          variant="secondary"
                          onPress={() => void handleEnrollBio()}
                        />
                      </View>
                    }
                  >
                    <View style={{ gap: 8 }}>
                      <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.positive }}>
                        Biometric signing enrolled
                      </Text>
                      <FresnicaButton
                        label="Disable Biometric Signing"
                        variant="secondary"
                        onPress={() => void handleRevokeBio()}
                      />
                    </View>
                  </If>
                </FresnicaCard>

                <If when={w().walletType === "mnemonic"}>
                  <FresnicaCard gap={10}>
                    <SectionTitle
                      eyebrow="HD Derivation"
                      title="Derive HD Sub-Account"
                      subtitle="Derive m/44'/148'/{index}' directly from this mnemonic wallet"
                    />
                    <FieldInput
                      label="Derived wallet name"
                      placeholder="e.g. Savings-1"
                      value={hdName()}
                      onChange={(v) => hdName.set(v)}
                    />
                    <FieldInput
                      label="Derivation index"
                      placeholder="1"
                      value={hdIndex()}
                      onChange={(v) => hdIndex.set(v)}
                    />
                    <FieldInput
                      label="Source passcode"
                      placeholder="Enter current passcode"
                      value={hdPasscode()}
                      masked={true}
                      onChange={(v) => hdPasscode.set(v)}
                    />
                    <FresnicaButton label="Derive HD account" variant="secondary" onPress={handleDeriveHd} />
                  </FresnicaCard>
                </If>

                <FresnicaCard gap={10}>
                  <SectionTitle
                    eyebrow="Watch-Only Conversion"
                    title="Detach Signing Key"
                    subtitle="Keep public address watch-only while erasing encrypted envelope"
                  />
                  <FieldInput
                    label="Detach passcode"
                    placeholder="Confirm wallet passcode"
                    value={detachPasscode()}
                    masked={true}
                    onChange={(v) => detachPasscode.set(v)}
                  />
                  <FresnicaButton label="Detach signer (Watch-only)" variant="secondary" onPress={handleDetach} />
                </FresnicaCard>
              </View>
            </If>

            <If when={!w().protected}>
              <FresnicaCard gap={10}>
                <SectionTitle
                  eyebrow="Upgrade Watch-Only"
                  title="Attach Signing Material"
                  subtitle="Attach matching mnemonic phrase or secret key verified against this address"
                />
                <SegmentedControl
                  options={[
                    { id: "phrase", label: "Mnemonic Phrase" },
                    { id: "secret", label: "Secret Key" },
                  ]}
                  selected={attachKind()}
                  onSelect={(id) => attachKind.set(id)}
                />
                <FieldInput
                  label={attachKind() === "phrase" ? "Matching recovery phrase" : "Matching secret key (S...)"}
                  placeholder={attachKind() === "phrase" ? "word1 word2 ..." : "S..."}
                  value={attachMaterial()}
                  masked={attachKind() === "secret"}
                  onChange={(v) => attachMaterial.set(v)}
                />
                <FieldInput
                  label="Attach passcode"
                  placeholder="Set wallet passcode"
                  value={attachPasscode()}
                  masked={true}
                  onChange={(v) => attachPasscode.set(v)}
                />
                <FresnicaButton label="Attach signer" onPress={handleAttach} />
              </FresnicaCard>
            </If>

            <FresnicaCard gap={8}>
              <SectionTitle
                eyebrow="Danger Zone"
                title="Delete Wallet"
                subtitle="Removes WalletRecord and atomically clears its redb dApp grants & cache"
              />
              <FresnicaButton
                label="Remove wallet"
                variant="danger"
                onPress={removeSelectedWallet}
              />
            </FresnicaCard>
          </View>
        )}
      </If>
    </View>
  );
}
