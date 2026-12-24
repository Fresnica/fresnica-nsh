import { exactWallet, type WalletTarget } from "../core/accountManagement";
import { Scroll, Text, View, computed, cleanup, effect, lifecycle, signal } from "nsh";
import { t } from "../i18n";
import { activeTab, homeStack, inspectedWalletName } from "../state/navigation";
import {
  appTheme,
  attachWalletMnemonic,
  requiresExistingAppPassphrase,
  protectionErrorText,
  attachWalletSecret,
  copySecretWithAutoClear,
  detachWalletSigner,
  errorBanner,
  isWalletBackupDeferred,
  network,
  removeSelectedWallet,
  renameWallet,
  revealWalletBackup,
  selectWallet,
  selectedWallet,
  setWalletHidden,
  statusBanner,
  walletDisplayName,
  wallets,
  visibleWallets,
} from "../state/wallet";
import { AppPassphraseFields, createAppPassphraseFields } from "../ui/AppPassphraseFields";
import { ResumeBackupSheet } from "./ResumeBackupSheet";
import type { RevealedBackup } from "../types";
import {
  AccountAvatar,
  BottomSheet,
  CopyAddressButton,
  FieldInput,
  FresnicaButton,
  GroupedCard,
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
      <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>{props.label}</Text>
      <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textPrimary }}>
        {props.value}
      </Text>
    </View>
  );
}

export function AccountDetailsScreen(props: { onBack: () => void }) {
  const target: WalletTarget | null = inspectedWalletName() ?? selectedWallet();
  const targetWallet = computed(() => target ? exactWallet(wallets(), target, network()) ?? null : null);
  const visibilityError = signal<string | null>(null);

  const renameOpen = signal(false);
  const labelInput = signal("");

  const revealOpen = signal(false);
  const revealPasscode = signal("");
  const revealed = signal<RevealedBackup | null>(null);

  const attachOpen = signal(false);
  const attachKind = signal<"secret" | "mnemonic">("secret");
  const attachMaterial = signal("");
  const attachProtection = createAppPassphraseFields();
  const attachPasscode = attachProtection.value;
  cleanup(attachProtection.reset);
  effect(() => {
    if (lifecycle() === "background") queueMicrotask(() => {
      if (lifecycle() === "background") attachProtection.reset();
    });
  });

  const detachOpen = signal(false);
  const detachPasscode = signal("");

  const resumeTarget = signal<{ name: string; address: string } | null>(null);
  const deleteTarget = signal<WalletTarget | null>(null);
  const sheetMsg = signal<string | null>(null);

  const ensureSelectedTarget = () => {
    const w = targetWallet();
    if (!w || w.hidden) return false;
    if (selectedWallet()?.name !== w.name) selectWallet(w.name);
    return selectedWallet()?.name === w.name && selectedWallet()?.address === w.address;
  };

  const handleRename = () => {
    const w = targetWallet();
    if (!w) return;
    sheetMsg.set(null);
    try {
      renameWallet(w.name, labelInput(), w);
      renameOpen.set(false);
      statusBanner.set(t("account.labelUpdated"));
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleReveal = () => {
    const w = targetWallet();
    if (!w) return;
    sheetMsg.set(null);
    try {
      revealed.set(revealWalletBackup(revealPasscode(), w));
      revealPasscode.set("");
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleAttach = () => {
    const w = targetWallet();
    if (!w) return;
    sheetMsg.set(null);
    try {
      if (attachKind() === "secret") {
        attachWalletSecret(attachMaterial(), attachPasscode(), attachProtection.confirmation(), attachProtection.shortRiskAccepted(), w);
      } else {
        attachWalletMnemonic(attachMaterial(), attachPasscode(), attachProtection.confirmation(), attachProtection.shortRiskAccepted(), w);
      }
      attachMaterial.set("");
      attachProtection.reset();
      attachOpen.set(false);
    } catch (err) {
      sheetMsg.set(protectionErrorText(err));
    }
  };

  const handleDetach = () => {
    const w = targetWallet();
    if (!w) return;
    sheetMsg.set(null);
    try {
      detachWalletSigner(detachPasscode(), w);
      detachPasscode.set("");
      detachOpen.set(false);
    } catch (err) {
      sheetMsg.set(String(err));
    }
  };

  const handleDelete = () => {
    const target = deleteTarget();
    if (!target || !removeSelectedWallet(target)) {
      sheetMsg.set(errorBanner() ?? t("accounts.delete.error"));
      return;
    }
    deleteTarget.set(null);
    inspectedWalletName.set(null);
    props.onBack();
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("account.title")}
        onBack={() => {
          inspectedWalletName.set(null);
          props.onBack();
        }}
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 32, gap: 18 }}>
          <If when={targetWallet()}>
            {(w) => (
              <View style={{ gap: 18 }}>
                {/* Centered avatar + name + ghost Rename (1:1 with ref-mobile AccountDetailsScreen) */}
                <View style={{ alignItems: "center", gap: 8, paddingVertical: 8 }}>
                  <AccountAvatar address={w().address} size={49} />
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
                  <FresnicaButton
                    label={t("account.rename")}
                    variant="secondary"
                    compact={true}
                    onPress={() => {
                      sheetMsg.set(null);
                      labelInput.set(w().label ?? "");
                      renameOpen.set(true);
                    }}
                  />
                </View>

                {/* Info Card: Identity / Access / Network / Visibility + Copy address */}
                <GroupedCard>
                  <InfoRow label={t("account.identity")} value={t("account.classic")} />
                  <If when={!w().protected}>
                    <InfoRow label={t("account.access")} value={t("common.readOnly")} />
                  </If>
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
                      gap: 10,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                    }}
                  >
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 12,
                        lineHeight: 17,
                        color: appTheme().colors.textSecondary,
                      }}
                    >
                      {w().address}
                    </Text>
                    <CopyAddressButton address={w().address} />
                  </View>
                </GroupedCard>

                {/* Wallet actions (visible accounts only): Send & Manage assets side-by-side */}
                <If when={!w().hidden}>
                  <View style={{ gap: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                      {t("account.walletActions")}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <View style={{ flex: 1 }}>
                        <FresnicaButton
                          label={t("home.send")}
                          onPress={() => {
                            if (!ensureSelectedTarget()) return;
                            activeTab.set("home");
                            homeStack.setRoutes(["home", "send-form"]);
                          }}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <FresnicaButton
                          label={t("home.manageAssets")}
                          variant="secondary"
                          onPress={() => {
                            if (!ensureSelectedTarget()) return;
                            activeTab.set("home");
                            homeStack.setRoutes(["home", "manage-assets"]);
                          }}
                        />
                      </View>
                    </View>
                  </View>
                </If>

                {/* Security: Complete backup OR Recovery phrase + Convert to watch-only OR Add signing key */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                    {t("account.security")}
                  </Text>
                  <If when={isWalletBackupDeferred(w().name)}>
                    <FresnicaButton
                      label={t("account.completeBackup")}
                      variant="secondary"
                      onPress={() => {
                        resumeTarget.set({ name: w().name, address: w().address });
                      }}
                    />
                  </If>
                  <If
                    when={!isWalletBackupDeferred(w().name) && w().protected}
                    else={
                      <If when={!w().protected}>
                        <FresnicaButton
                          label={t("account.addSigningKey")}
                          variant="secondary"
                          onPress={() => {
                            sheetMsg.set(null);
                            attachOpen.set(true);
                          }}
                        />
                      </If>
                    }
                  >
                    <View style={{ gap: 8 }}>
                      <FresnicaButton
                        label={t("account.revealSecretKey")}
                        variant="secondary"
                        onPress={() => {
                          sheetMsg.set(null);
                          revealed.set(null);
                          revealOpen.set(true);
                        }}
                      />
                      <FresnicaButton
                        label={t("account.convertWatchOnly")}
                        variant="secondary"
                        onPress={() => {
                          sheetMsg.set(null);
                          detachOpen.set(true);
                        }}
                      />
                    </View>
                  </If>
                </View>

                {/* Local actions: Hide / Restore + Remove from device */}
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                    {t("account.localActions")}
                  </Text>
                  <FresnicaButton
                    label={w().hidden ? t("account.unhideAccount") : t("account.hideAccount")}
                    variant="secondary"
                    disabled={!w().hidden && visibleWallets().length <= 1}
                    onPress={() => {
                      visibilityError.set(null);
                      try {
                        setWalletHidden(w().name, !w().hidden, w());
                      } catch (err) {
                        visibilityError.set(String(err));
                      }
                    }}
                  />
                  <If when={!w().hidden && visibleWallets().length <= 1}><Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>{t("accounts.visibility.lastVisible")}</Text></If>
                  <If when={visibilityError()}><Text style={{ color: appTheme().colors.textPrimary }}>{visibilityError()}</Text></If>
                  <FresnicaButton
                    label={t("account.removeFromDevice")}
                    variant="danger"
                    onPress={() => { sheetMsg.set(null); deleteTarget.set({ name: w().name, address: w().address, network: w().network }); }}
                  />
                </View>
              </View>
            )}
          </If>
        </View>
      </Scroll>

      {/* Rename Sheet */}
      <BottomSheet open={renameOpen()} title={t("account.rename")} onClose={() => renameOpen.set(false)}>
        <FieldInput label={t("onboarding.walletName")} placeholder="" value={labelInput()} onChange={(v) => labelInput.set(v)} />
        <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
        <FresnicaButton label={t("common.save")} onPress={handleRename} />
      </BottomSheet>

      {/* Reveal Recovery Phrase / Secret Key Sheet */}
      <BottomSheet
        sensitive={true}
        open={revealOpen()}
        title={t("account.revealSecretKey")}
        onClose={() => {
          revealPasscode.set("");
          revealed.set(null);
          revealOpen.set(false);
        }}
      >
        <If
          when={revealed()}
          else={
            <View style={{ gap: 12 }}>
              <FieldInput
                label={t("common.passcode")}
                placeholder="••••••"
                value={revealPasscode()}
                masked={true}
                onChange={(v) => revealPasscode.set(v)}
              />
              <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
              <FresnicaButton label={t("common.confirm")} onPress={handleReveal} />
            </View>
          }
        >
          {(r) => (
            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                {r().mnemonic || r().secret || ""}
              </Text>
              <FresnicaButton
                label={t("common.copy")}
                variant="secondary"
                onPress={() => {
                  const val = r().mnemonic || r().secret || "";
                  if (val) copySecretWithAutoClear(val);
                  statusBanner.set(t("common.copied"));
                }}
              />
              <FresnicaButton
                label={t("common.done")}
                onPress={() => {
                  revealed.set(null);
                  revealOpen.set(false);
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>

      {/* Add Signing Key Sheet */}
      <BottomSheet
        sensitive={true}
        open={attachOpen()}
        title={t("account.addSigningKey")}
        onClose={() => {
          attachMaterial.set("");
          attachProtection.reset();
          attachOpen.set(false);
        }}
      >
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <FresnicaButton
                label={t("onboarding.importSecretTitle")}
                variant={attachKind() === "secret" ? "primary" : "secondary"}
                compact={true}
                onPress={() => attachKind.set("secret")}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FresnicaButton
                label={t("onboarding.importPhraseTitle")}
                variant={attachKind() === "mnemonic" ? "primary" : "secondary"}
                compact={true}
                onPress={() => attachKind.set("mnemonic")}
              />
            </View>
          </View>
          <FieldInput
            label={attachKind() === "secret" ? t("account.secretKeyPlaceholder") : t("onboarding.phraseLabel")}
            placeholder={attachKind() === "secret" ? "S..." : "..."}
            value={attachMaterial()}
            masked={true}
            onChange={(v) => attachMaterial.set(v)}
          />
          <AppPassphraseFields fields={attachProtection} existing={requiresExistingAppPassphrase()} />
          <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
          <FresnicaButton label={t("common.confirm")} disabled={!attachProtection.ready(requiresExistingAppPassphrase())} onPress={handleAttach} />
        </View>
      </BottomSheet>

      {/* Convert to Watch-Only Sheet */}
      <BottomSheet
        sensitive={true}
        open={detachOpen()}
        title={t("account.convertWatchOnly")}
        onClose={() => {
          detachPasscode.set("");
          detachOpen.set(false);
        }}
      >
        <View style={{ gap: 12 }}>
          <FieldInput
            label={t("common.passcode")}
            placeholder="••••••"
            value={detachPasscode()}
            masked={true}
            onChange={(v) => detachPasscode.set(v)}
          />
          <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
          <FresnicaButton label={t("account.convertWatchOnly")} variant="danger" onPress={handleDetach} />
        </View>
      </BottomSheet>

      <If when={resumeTarget()}>
        {(target) => <ResumeBackupSheet name={target().name} address={target().address} onClose={() => resumeTarget.set(null)} />}
      </If>

      {/* Remove Account Sheet */}
      <BottomSheet open={deleteTarget() !== null} title={t("account.removeFromDevice")} onClose={() => deleteTarget.set(null)}>
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
            {t("account.deleteConfirmHint")}
          </Text>
          <If when={sheetMsg()}>{(m) => <Text style={{ color: appTheme().colors.negative }}>{m()}</Text>}</If>
          <FresnicaButton label={t("accounts.delete.confirm")} variant="danger" onPress={handleDelete} />
          <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={() => deleteTarget.set(null)} />
        </View>
      </BottomSheet>
    </View>
  );
}
