import { Clipboard, Scroll, Text, View, signal } from "nsh";
import { copySensitiveText } from "nsh-privacy-shield";
import { t } from "../i18n";
import { homeStack, settingsStack, activeTab } from "../state/navigation";
import {
  appTheme,
  attachWalletMnemonic,
  attachWalletSecret,
  biometricsAvailable,
  deriveHdWallet,
  detachWalletSigner,
  enrollWalletBiometrics,
  isWalletBiometricEnrolled,
  network,
  removeSelectedWallet,
  renameWallet,
  reprotectWalletPasscode,
  revealWalletBackup,
  revokeWalletBiometrics,
  selectedWallet,
  setWalletHidden,
  statusBanner,
  walletDisplayName,
} from "../state/wallet";
import type { RevealedBackup } from "../types";
import {
  AccountAvatar,
  BottomSheet,
  CopyAddressButton,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  ListRow,
  SubpageHeader,
} from "../ui/components";

function InfoRow(props: { label: string; value: string; last?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        paddingHorizontal: 14,
        paddingVertical: 13,
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
        gap: 12,
      }}
    >
      <Text style={{ fontSize: 14, color: appTheme().colors.textSecondary }}>{props.label}</Text>
      <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textPrimary }}>
        {props.value}
      </Text>
    </View>
  );
}

export function AccountDetailsScreen(props: { onBack: () => void }) {
  const revealOpen = signal(false);
  const revealPasscode = signal("");
  const revealed = signal<RevealedBackup | null>(null);

  const reprotectOpen = signal(false);
  const curPasscode = signal("");
  const newPasscode = signal("");

  const bioOpen = signal(false);
  const bioPasscode = signal("");

  const hdOpen = signal(false);
  const hdName = signal("");
  const hdIndex = signal("1");
  const hdPasscode = signal("");

  const attachOpen = signal(false);
  const attachKind = signal<"secret" | "mnemonic">("secret");
  const attachMaterial = signal("");
  const attachPasscode = signal("");

  const detachOpen = signal(false);
  const detachPasscode = signal("");

  const deleteOpen = signal(false);
  const busy = signal(false);
  const labelOpen = signal(false);
  const labelInput = signal("");
  const sheetMsg = signal<string | null>(null);

  const handleReveal = () => {
    sheetMsg.set(null);
    try {
      revealed.set(revealWalletBackup(revealPasscode()));
      revealPasscode.set("");
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleReprotect = () => {
    sheetMsg.set(null);
    try {
      const ok = reprotectWalletPasscode(curPasscode(), newPasscode());
      if (ok) {
        curPasscode.set("");
        newPasscode.set("");
        reprotectOpen.set(false);
      } else {
        sheetMsg.set("Current passcode is incorrect or new passcode is invalid");
      }
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleEnrollBio = async () => {
    sheetMsg.set(null);
    busy.set(true);
    try {
      await enrollWalletBiometrics(bioPasscode());
      bioPasscode.set("");
      sheetMsg.set("Biometric signing enrolled");
    } catch (err) {
      sheetMsg.set(String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleRevokeBio = async () => {
    busy.set(true);
    try {
      await revokeWalletBiometrics();
      sheetMsg.set("Biometric signing disabled");
    } finally {
      busy.set(false);
    }
  };

  const handleDeriveHd = () => {
    sheetMsg.set(null);
    try {
      const idx = Math.max(0, parseInt(hdIndex().trim() || "1", 10) || 1);
      deriveHdWallet(hdName(), idx, hdPasscode());
      hdName.set("");
      hdPasscode.set("");
      hdOpen.set(false);
      props.onBack();
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleAttach = () => {
    sheetMsg.set(null);
    try {
      if (attachKind() === "secret") {
        attachWalletSecret(attachMaterial(), attachPasscode());
      } else {
        attachWalletMnemonic(attachMaterial(), attachPasscode());
      }
      attachMaterial.set("");
      attachPasscode.set("");
      attachOpen.set(false);
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleDetach = () => {
    sheetMsg.set(null);
    try {
      detachWalletSigner(detachPasscode());
      detachPasscode.set("");
      detachOpen.set(false);
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleDelete = () => {
    removeSelectedWallet();
    deleteOpen.set(false);
    props.onBack();
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader title={t("account.title")} onBack={props.onBack} />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 32, gap: 18 }}>
          <If when={selectedWallet()}>
            {(w) => (
              <View style={{ gap: 18 }}>
                {/* Centered avatar header card matching 09_account_details.png */}
                <FresnicaCard gap={10} padding={20}>
                  <View style={{ alignItems: "center", gap: 10 }}>
                    <AccountAvatar address={w().address} size={60} />
                    <Text
                      style={{
                        fontSize: 20,
                        lineHeight: 26,
                        fontWeight: "700",
                        color: appTheme().colors.textPrimary,
                      }}
                    >
                      {walletDisplayName(w())}
                    </Text>
                    <If when={w().label?.trim()}>
                      <Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>
                        {w().name}
                      </Text>
                    </If>
                  </View>
                </FresnicaCard>

                {/* Summary key-value table */}
                <GroupedCard>
                  <InfoRow label={t("account.type")} value={t("account.classic")} />
                  <InfoRow
                    label={t("account.access")}
                    value={w().protected ? t("common.protected") : t("common.readOnly")}
                  />
                  <InfoRow
                    label={t("account.network")}
                    value={network() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                  />
                  <InfoRow
                    label={t("account.visibility")}
                    value={w().hidden ? t("account.hidden") : t("account.visible")}
                  />
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      gap: 10,
                    }}
                  >
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 12,
                        lineHeight: 17,
                        color: appTheme().colors.textPrimary,
                      }}
                    >
                      {w().address}
                    </Text>
                    <CopyAddressButton address={w().address} />
                  </View>
                </GroupedCard>

                {/* Wallet actions */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {t("account.walletActions")}
                  </Text>
                  <FresnicaButton
                    label={t("account.editLabel")}
                    variant="secondary"
                    icon="pencil"
                    onPress={() => {
                      sheetMsg.set(null);
                      labelInput.set(w().label ?? "");
                      labelOpen.set(true);
                    }}
                  />
                  <FresnicaButton
                    label={w().hidden ? t("account.unhideAccount") : t("account.hideAccount")}
                    variant="secondary"
                    icon={w().hidden ? "eye" : "eyeOff"}
                    onPress={() => {
                      try {
                        setWalletHidden(w().name, !w().hidden);
                      } catch (err) {
                        sheetMsg.set(String(err));
                      }
                    }}
                  />
                  <Text style={{ fontSize: 12, lineHeight: 17, color: appTheme().colors.textTertiary }}>
                    {t("account.hideHint")}
                  </Text>
                  <FresnicaButton
                    label={t("home.manageAssets")}
                    variant="secondary"
                    onPress={() => {
                      activeTab.set("home");
                      homeStack.setRoutes(["home", "manage-assets"]);
                    }}
                  />
                </View>

                {/* Security section */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {t("account.security")}
                  </Text>
                  <If
                    when={w().protected}
                    else={
                      <FresnicaButton
                        label="Add signing"
                        variant="secondary"
                        onPress={() => {
                          sheetMsg.set(null);
                          attachOpen.set(true);
                        }}
                      />
                    }
                  >
                    <View style={{ gap: 8 }}>
                      <FresnicaButton
                        label="Biometric Signing"
                        variant="secondary"
                        icon="fingerprint"
                        onPress={() => {
                          sheetMsg.set(null);
                          bioOpen.set(true);
                        }}
                      />
                      <FresnicaButton
                        label="Reveal Secret Key"
                        variant="secondary"
                        icon="keyRound"
                        onPress={() => {
                          sheetMsg.set(null);
                          revealed.set(null);
                          revealOpen.set(true);
                        }}
                      />
                      <FresnicaButton
                        label="Change Passcode"
                        variant="secondary"
                        icon="lock"
                        onPress={() => {
                          sheetMsg.set(null);
                          reprotectOpen.set(true);
                        }}
                      />
                      <FresnicaButton
                        label="Derive HD Sub-Account"
                        variant="secondary"
                        icon="gitFork"
                        onPress={() => {
                          sheetMsg.set(null);
                          hdOpen.set(true);
                        }}
                      />
                      <FresnicaButton
                        label="Convert to Read-Only"
                        variant="secondary"
                        onPress={() => {
                          sheetMsg.set(null);
                          detachOpen.set(true);
                        }}
                      />
                    </View>
                  </If>
                </View>

                {/* Local account */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {t("account.localAccount")}
                  </Text>
                  <FresnicaButton
                    label={t("account.deleteAccount")}
                    variant="danger"
                    icon="trash2"
                    onPress={() => deleteOpen.set(true)}
                  />
                </View>
              </View>
            )}
          </If>
        </View>
      </Scroll>

      {/* Reveal Backup Sheet */}
      <BottomSheet open={revealOpen()} title="Reveal Backup" onClose={() => { revealOpen.set(false); revealed.set(null); }}>
        <If
          when={revealed()}
          else={
            <View style={{ gap: 10 }}>
              <FieldInput label="Wallet passcode" placeholder="Enter passcode" value={revealPasscode()} masked={true} onChange={(v) => revealPasscode.set(v)} />
              <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
              <FresnicaButton label="Reveal" onPress={handleReveal} />
            </View>
          }
        >
          {(r) => (
            <View style={{ gap: 10 }}>
              <If when={r().secret}>
                {(sec) => (
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>Secret key</Text>
                    <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>{sec()}</Text>
                  </View>
                )}
              </If>
              <If when={r().mnemonic}>
                {(phrase) => (
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>Recovery phrase</Text>
                    <Text style={{ fontSize: 13, color: appTheme().colors.textPrimary }}>{phrase()}</Text>
                  </View>
                )}
              </If>
              <FresnicaButton
                label="Copy secret"
                variant="secondary"
                icon="copy"
                onPress={() => {
                  if (r().secret) { if (!copySensitiveText(r().secret!)) void Clipboard.writeText(r().secret!); }
                  statusBanner.set("Copied secret key");
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>

      {/* Change Passcode Sheet */}
      <BottomSheet open={reprotectOpen()} title="Change Passcode" onClose={() => reprotectOpen.set(false)}>
        <FieldInput label="Current passcode" placeholder="Current passcode" value={curPasscode()} masked={true} onChange={(v) => curPasscode.set(v)} />
        <FieldInput label="New passcode" placeholder="New passcode" value={newPasscode()} masked={true} onChange={(v) => newPasscode.set(v)} />
        <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
        <FresnicaButton label="Update passcode" onPress={handleReprotect} />
      </BottomSheet>

      {/* Biometric Signing Sheet */}
      <BottomSheet open={bioOpen()} title="Biometric Signing" onClose={() => bioOpen.set(false)}>
        <If
          when={isWalletBiometricEnrolled()}
          else={
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                Enroll device-protected signing to approve transactions without typing your passcode.
              </Text>
              <FieldInput label="Wallet passcode" placeholder="Enter passcode to enroll" value={bioPasscode()} masked={true} onChange={(v) => bioPasscode.set(v)} />
              <FresnicaButton label="Enroll Biometric Signing" disabled={busy()} onPress={() => void handleEnrollBio()} />
            </View>
          }
        >
          <View style={{ gap: 10 }}>
            <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.actionPrimary }}>
              Biometric signing enrolled
            </Text>
            <FresnicaButton label="Disable Biometric Signing" variant="danger" disabled={busy()} onPress={() => void handleRevokeBio()} />
          </View>
        </If>
        <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>{m()}</Text>}</If>
        <FresnicaButton label={t("common.close")} variant="secondary" onPress={() => bioOpen.set(false)} />
      </BottomSheet>

      {/* Derive HD Sub-Account Sheet */}
      <BottomSheet open={hdOpen()} title="Derive HD Sub-Account" onClose={() => hdOpen.set(false)}>
        <FieldInput label="Derived wallet name" placeholder="Sub-account 1" value={hdName()} onChange={(v) => hdName.set(v)} />
        <FieldInput label="Account index" placeholder="1" value={hdIndex()} onChange={(v) => hdIndex.set(v)} />
        <FieldInput label="Source passcode" placeholder="Enter source wallet passcode" value={hdPasscode()} masked={true} onChange={(v) => hdPasscode.set(v)} />
        <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
        <FresnicaButton label="Derive HD account" onPress={handleDeriveHd} />
      </BottomSheet>

      {/* Attach Signing Sheet */}
      <BottomSheet open={attachOpen()} title="Add signing" onClose={() => attachOpen.set(false)}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <FresnicaButton label="Secret Key" variant={attachKind() === "secret" ? "primary" : "secondary"} compact={true} onPress={() => attachKind.set("secret")} />
          <FresnicaButton label="Recovery Phrase" variant={attachKind() === "mnemonic" ? "primary" : "secondary"} compact={true} onPress={() => attachKind.set("mnemonic")} />
        </View>
        <FieldInput
          label={attachKind() === "secret" ? "Secret key (S...)" : "Recovery phrase"}
          placeholder={attachKind() === "secret" ? "S..." : "word1 word2 ..."}
          value={attachMaterial()}
          masked={true}
          onChange={(v) => attachMaterial.set(v)}
        />
        <FieldInput label="New passcode" placeholder="Choose passcode" value={attachPasscode()} masked={true} onChange={(v) => attachPasscode.set(v)} />
        <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
        <FresnicaButton label="Enable signing" onPress={handleAttach} />
      </BottomSheet>

      {/* Detach Sheet */}
      <BottomSheet open={detachOpen()} title="Convert to Read-Only" onClose={() => detachOpen.set(false)}>
        <FieldInput label="Wallet passcode" placeholder="Enter passcode" value={detachPasscode()} masked={true} onChange={(v) => detachPasscode.set(v)} />
        <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
        <FresnicaButton label="Remove secret key" variant="danger" onPress={handleDetach} />
      </BottomSheet>

      {/* Delete Sheet */}
      <BottomSheet open={labelOpen()} title={t("account.editLabel")} onClose={() => labelOpen.set(false)}>
        <FieldInput
          label={t("account.editLabel")}
          placeholder={t("account.labelPlaceholder")}
          value={labelInput()}
          onChange={(v) => labelInput.set(v)}
        />
        <If when={sheetMsg()}>
          {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
        </If>
        <FresnicaButton
          label={t("common.done")}
          onPress={() => {
            const w = selectedWallet();
            if (!w) return;
            try {
              renameWallet(w.name, labelInput());
              labelOpen.set(false);
            } catch (err) {
              sheetMsg.set(err instanceof Error ? err.message : String(err));
            }
          }}
        />
      </BottomSheet>

      <BottomSheet open={deleteOpen()} title={t("account.deleteAccount")} onClose={() => deleteOpen.set(false)}>
        <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
          Remove this account from this device? Make sure you have backed up your recovery phrase or secret key.
        </Text>
        <FresnicaButton label="Confirm delete account" variant="danger" onPress={handleDelete} />
      </BottomSheet>
    </View>
  );
}
