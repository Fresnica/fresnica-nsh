import { exactWallet, type WalletTarget } from "../core/accountManagement";
import { Image, Scroll, Text, View, computed, cleanup, effect, lifecycle, platform, signal } from "nsh";
import { t } from "../i18n";
import { recoveryExportText, securityCodeError } from "../core/securityPolicy";
import {
  checkMnemonicWordFormat,
  checkStellarSecretFormat,
  isSupportedMnemonicImportLanguage,
  parseAccountImportIndex,
} from "../core/ref/capabilities/account/accountImportFormat";
import { discreetAccountLabel } from "../core/ref/discreetAccountLabel";
import { FresnicaQr } from "fresnica/native";
import { MnemonicWordGrid } from "./GeneratedWalletBackup";
import { activeTab, activatePrimaryTab, homeStack, inspectedWalletName, settingsStack } from "../state/navigation";
import {
  appTheme,
  appLocked,
  backupScreenEpoch,
  clearSensitiveClipboardNow,
  discreetMode,
  attachWalletMnemonic,
  requiresExistingAppPassphrase,
  protectionErrorText,
  attachWalletSecret,
  copySecretWithAutoClear,
  canConvertToWatchOnly,
  convertAccountToWatchOnly,
  errorBanner,
  isWalletBackupDeferred,
  isWalletReadOnly,
  network,
  canRevealRecoveryMaterial,
  removeSelectedWallet,
  renameWallet,
  revealWalletBackupVerified,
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
  AccountIdentity,
  AccountIdentityCard,
  AccountAvatar,
  BottomSheet,
  AppSwitchRow,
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
  const revealing = signal(false);
  let revealAbort: AbortController | null = null;
  let materialInView: RevealedBackup | null = null;
  const revealed = signal(false);
  const recoveryQr = signal(false);
  const recoveryCopyStatus = signal(false);
  const revealDeadline = signal(0);
  const revealMonotonicDeadline = signal(0);
  const reviewTab = activeTab();
  let revealEpoch = -1;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let secretCopied = false;
  const recoveryContextCurrent = () => {
    const w = targetWallet();
    return lifecycle() === "active" && !appLocked() && !!w && canRevealRecoveryMaterial(w) &&
      activeTab() === reviewTab && (reviewTab === "home" ? homeStack.routes() : settingsStack.routes()).at(-1) === "account-details" &&
      revealEpoch === backupScreenEpoch();
  };
  const disclosureCurrent = () => {
    if (!revealOpen() || !recoveryContextCurrent()) return null;
    if (Date.now() >= revealDeadline() || performance.now() >= revealMonotonicDeadline()) return null;
    return revealed() ? materialInView : null;
  };

  const clearRecovery = () => {
    if (revealAbort) {
      revealAbort.abort();
      revealAbort = null;
    }
    revealing.set(false);
    if (expiryTimer !== undefined) clearTimeout(expiryTimer);
    expiryTimer = undefined;
    revealDeadline.set(0);
    revealMonotonicDeadline.set(0);
    revealPasscode.set("");
    materialInView = null;
    revealed.set(false);
    recoveryQr.set(false);
    recoveryCopyStatus.set(false);
    if (secretCopied) clearSensitiveClipboardNow();
    secretCopied = false;
  };
  const closeRecovery = () => {
    clearRecovery();
    revealOpen.set(false);
  };
  cleanup(clearRecovery);
  effect(() => {
    if (revealOpen() && !recoveryContextCurrent()) queueMicrotask(() => {
      if (revealOpen() && !recoveryContextCurrent()) closeRecovery();
    });
  });

  const attachOpen = signal(false);
  const attachKind = signal<"secret" | "mnemonic">("secret");
  const attachMaterial = signal("");
  const attachMnemonicPassphrase = signal("");
  const attachMnemonicIndex = signal("0");
  const attachMnemonicLanguage = signal("");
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
  const detachBackupAck = signal(false);
  const detachBusy = signal(false);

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

  const handleReveal = async () => {
    const w = targetWallet();
    const passcode = revealPasscode();
    if (!w || !revealOpen() || !recoveryContextCurrent() || !passcode || revealing()) return;
    sheetMsg.set(null);
    if (revealAbort) revealAbort.abort();
    const controller = new AbortController();
    revealAbort = controller;
    revealing.set(true);
    try {
      const material = await revealWalletBackupVerified(
        passcode,
        w,
        controller.signal,
        () => {
          if (!recoveryContextCurrent() || !revealOpen()) {
            throw securityCodeError("recovery-context-changed");
          }
        },
      );
      if (revealAbort !== controller || controller.signal.aborted || !recoveryContextCurrent() || !revealOpen() ||
          !(material.kind === "mnemonic" ? material.mnemonic?.trim() : material.kind === "secret" && material.secret?.trim())) {
        if (revealAbort === controller) clearRecovery();
        sheetMsg.set(t("recovery.error"));
        return;
      }
      clearRecovery();
      revealDeadline.set(Date.now() + 60_000);
      revealMonotonicDeadline.set(performance.now() + 60_000);
      materialInView = material;
      revealed.set(true);
      expiryTimer = setTimeout(() => clearRecovery(), 60_000);
    } catch (err) {
      if (revealAbort === controller) {
        revealAbort = null;
        revealing.set(false);
      }
      if (controller.signal.aborted) return;
      revealPasscode.set("");
      const msg = String(err).toLowerCase();
      const wrongPass = msg.includes("passcode") || msg.includes("passphrase") || msg.includes("decrypt") || msg.includes("incorrect");
      sheetMsg.set(t(wrongPass ? "passphrase.prompt.incorrect" : "recovery.error"));
    }
  };
  const copyRecoveryMaterial = () => {
    const material = disclosureCurrent();
    if (!material) return;
    const secret = recoveryExportText(material);
    if (!secret) return;
    try {
      recoveryCopyStatus.set(false);
      copySecretWithAutoClear(secret);
      secretCopied = true;
      if (disclosureCurrent() === material) recoveryCopyStatus.set(true);
      else clearSensitiveClipboardNow();
    } catch {
      if (disclosureCurrent() === material) sheetMsg.set(t("recovery.error"));
    }
  };
  const toggleRecoveryQr = () => {
    if (disclosureCurrent()?.mnemonic) recoveryQr.set(!recoveryQr());
  };
  // Only visibility is reactive. Build the image for the mounted view.
  const recoveryImage = () => {
    const phrase = disclosureCurrent()?.mnemonic;
    if (!phrase || !recoveryQr()) return "";
    try { return FresnicaQr.generateSvgDataUri(phrase, 220); }
    catch {
      queueMicrotask(() => {
        if (recoveryQr() && disclosureCurrent()) {
          recoveryQr.set(false);
          sheetMsg.set(t("recovery.error"));
        }
      });
      return "";
    }
  };

  const handleAttach = () => {
    const w = targetWallet();
    if (!w) return;
    sheetMsg.set(null);
    try {
      if (attachKind() === "secret") {
        if (checkStellarSecretFormat(attachMaterial()) !== "valid") {
          sheetMsg.set(t("accounts.add.import.invalidSecretFormat"));
          return;
        }
        attachWalletSecret(attachMaterial(), attachPasscode(), attachProtection.confirmation(), attachProtection.shortRiskAccepted(), w);
      } else {
        if (checkMnemonicWordFormat(attachMaterial()) !== "valid") {
          sheetMsg.set(t("accounts.add.import.invalidMnemonicFormat"));
          return;
        }
        const parsedIdx = parseAccountImportIndex(attachMnemonicIndex());
        if (parsedIdx === undefined) {
          sheetMsg.set(t("accounts.add.import.invalidIndex"));
          return;
        }
        if (!isSupportedMnemonicImportLanguage(attachMnemonicLanguage())) {
          sheetMsg.set(t("accounts.add.import.invalidMaterial"));
          return;
        }
        attachWalletMnemonic(
          attachMaterial(),
          attachPasscode(),
          attachProtection.confirmation(),
          attachProtection.shortRiskAccepted(),
          w,
          {
            mnemonicPassphrase: attachMnemonicPassphrase(),
            accountIndex: parsedIdx,
            language: attachMnemonicLanguage(),
          },
        );
      }
      attachMaterial.set("");
      attachMnemonicPassphrase.set("");
      attachMnemonicIndex.set("0");
      attachMnemonicLanguage.set("");
      attachProtection.reset();
      attachOpen.set(false);
    } catch (err) {
      sheetMsg.set(protectionErrorText(err));
    }
  };

  const handleDetach = async () => {
    const w = targetWallet();
    if (!w || detachBusy() || !detachBackupAck() || !detachPasscode()) return;
    sheetMsg.set(null);
    detachBusy.set(true);
    const controller = new AbortController();
    try {
      await convertAccountToWatchOnly({
        target: w,
        passcode: detachPasscode(),
        backupAcknowledged: detachBackupAck(),
        signal: controller.signal,
      });
      detachPasscode.set("");
      detachBackupAck.set(false);
      detachOpen.set(false);
    } catch (err) {
      const msg = String(err);
      sheetMsg.set(
        msg.includes("watch-only-conversion-pending")
          ? t("accounts.convert.pending")
          : msg.includes("invalid")
            ? t("accounts.convert.invalidPassphrase")
            : protectionErrorText(err),
      );
    } finally {
      detachBusy.set(false);
      controller.abort();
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
                {/* Match the reference's shared, vertically centred account identity. */}
                <GroupedCard>
                  <View style={{ paddingHorizontal: 16, paddingVertical: 20, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
                    <View style={{ minWidth: 190, flex: 1 }}>
                      <AccountIdentity address={w().address} name={walletDisplayName(w())}
                        avatar={<AccountAvatar address={w().address} size={49} active={selectedWallet()?.name === w().name && !w().hidden} />}
                        addressContent={<View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <Text style={{ flex: 1, fontSize: 11, lineHeight: 17, color: appTheme().colors.textPrimary }}>{w().address}</Text>
                          <CopyAddressButton address={w().address} />
                        </View>}
                      />
                    </View>
                    <FresnicaButton label={t("account.rename")} variant="ghost" compact={true}
                      onPress={() => { sheetMsg.set(null); labelInput.set(w().label ?? ""); renameOpen.set(true); }} />
                  </View>
                </GroupedCard>

                {/* Info Card: Identity / Access / Network / Visibility + Copy address */}
                <GroupedCard>
                  <InfoRow label={t("account.identity")} value={w().address.startsWith("C") ? t("accounts.select.kind.contract") : t("account.classic")} />
                  <If when={isWalletReadOnly(w())}>
                    <InfoRow label={t("account.access")} value={t("common.readOnly")} />
                  </If>
                  <InfoRow
                    label={t("account.network")}
                    value={network() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                  />
                  <InfoRow
                    label={t("account.visibility")}
                    value={w().hidden ? t("account.hidden") : t("account.visible")}
                    last={true}
                  />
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
                          disabled={!w().protected}
                          onPress={() => {
                            if (!ensureSelectedTarget()) return;
                            activatePrimaryTab("home");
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
                            activatePrimaryTab("home");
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
                  <If when={isWalletBackupDeferred(w())}>
                    <FresnicaButton
                      label={t("account.completeBackup")}
                      variant="secondary"
                      onPress={() => {
                        resumeTarget.set({ name: w().name, address: w().address });
                      }}
                    />
                  </If>
                  <If
                    when={!isWalletBackupDeferred(w()) && w().protected}
                    else={
                      <If when={!w().protected && !w().hidden}>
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
                      <If when={canRevealRecoveryMaterial(w())}>
                        <FresnicaButton
                          label={t("account.revealSecretKey")}
                          variant="secondary"
                          onPress={() => {
                            sheetMsg.set(null);
                            clearRecovery();
                            revealEpoch = backupScreenEpoch();
                            revealOpen.set(true);
                          }}
                        />
                      </If>
                      <If when={canConvertToWatchOnly(w())}>
                        <FresnicaButton
                          label={t("account.convertWatchOnly")}
                          variant="secondary"
                          onPress={() => {
                            sheetMsg.set(null);
                            detachBackupAck.set(false);
                            detachPasscode.set("");
                            detachOpen.set(true);
                          }}
                        />
                      </If>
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
                    disabled={!w().hidden && (visibleWallets().length <= 1 || isWalletBackupDeferred(w()))}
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
                  <If when={!w().hidden && isWalletBackupDeferred(w())}><Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>{t("accounts.backup.beforeDelete")}</Text></If>
                  <If when={visibilityError()}><Text style={{ color: appTheme().colors.textPrimary }}>{visibilityError()}</Text></If>
                  <FresnicaButton
                    label={t("account.removeFromDevice")}
                    variant="danger"
                    disabled={isWalletBackupDeferred(w())}
                    onPress={() => { sheetMsg.set(null); deleteTarget.set({ name: w().name, address: w().address, network: w().network }); }}
                  />
                  <If when={isWalletBackupDeferred(w())}><Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>{t("accounts.backup.beforeDelete")}</Text></If>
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

      {/* Revelation lives in the same independently protected Android window.
          iOS cannot prevent screenshots; never claim that it can. */}
      <BottomSheet
        sensitive={true}
        open={revealOpen()}
        title={t("recovery.title")}
        onClose={closeRecovery}
      >
        <If when={revealOpen() && recoveryContextCurrent()}>
          <View style={{ gap: 12 }}>
            <If when={targetWallet()}>{w => (
              <AccountIdentityCard presentation="field" address={w().address}
                name={discreetMode() ? (discreetAccountLabel({ label: walletDisplayName(w()), address: w().address }) ?? t("accounts.defaultLabel")) : walletDisplayName(w())}
                showAddress={!discreetMode()} />
            )}</If>
            <Text style={{ fontSize: 12, lineHeight: 18, color: appTheme().colors.textSecondary }}>{t("recovery.warning")}</Text>
            <If when={platform.os === "ios"}><Text style={{ fontSize: 12, lineHeight: 18, color: appTheme().colors.textSecondary }}>{t("recovery.capture.iosScreenshot")}</Text></If>
            <If when={!!disclosureCurrent()} else={
              <View style={{ gap: 12 }}>
                <FieldInput label={t("common.passcode")} placeholder="••••••" value={revealPasscode()} masked={true}
                  onChange={v => revealPasscode.set(v)} />
                <FresnicaButton label={t("common.confirm")} disabled={!revealPasscode() || revealing()} onPress={() => { void handleReveal(); }} />
              </View>
            }>
              {() => (
                <View style={{ gap: 12 }}>
                  <If when={disclosureCurrent()?.kind === "mnemonic"} else={
                    <View style={{ borderWidth: 1, borderColor: appTheme().colors.border, borderRadius: 14, padding: 12 }}>
                      <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textPrimary }}>{disclosureCurrent()?.secret ?? ""}</Text>
                    </View>
                  }>
                    <MnemonicWordGrid phrase={disclosureCurrent()?.mnemonic ?? ""} />
                  </If>
                  <FresnicaButton label={t(disclosureCurrent()?.kind === "mnemonic" ? "recovery.copyPhrase" : "recovery.copy")} variant="secondary"
                    onPress={() => void copyRecoveryMaterial()} />
                  <If when={disclosureCurrent()?.kind === "mnemonic"}>
                    <FresnicaButton label={t(recoveryQr() ? "recovery.qr.hide" : "recovery.qr.show")} variant="secondary" onPress={toggleRecoveryQr} />
                    <If when={recoveryQr()}>{() => (
                      <View style={{ alignItems: "center", gap: 8 }}>
                        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("recovery.qr.warning")}</Text>
                        <View style={{ padding: 14, backgroundColor: "#FFFFFF", borderRadius: 12 }}>
                          <Image accessibilityLabel={t("recovery.qr.label")} src={recoveryImage()} style={{ width: 220, height: 220 }} />
                        </View>
                      </View>
                    )}</If>
                    <If when={disclosureCurrent()?.index !== undefined || Boolean(disclosureCurrent()?.language)}>
                      <View style={{ gap: 4 }}>
                        <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>{t("recovery.details")}</Text>
                        <If when={disclosureCurrent()?.index !== undefined}><Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("accounts.add.import.mnemonicIndex")}: {disclosureCurrent()?.index}</Text></If>
                        <If when={disclosureCurrent()?.language}><Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("recovery.details.language")}: {disclosureCurrent()?.language}</Text></If>
                      </View>
                    </If>
                  </If>
                  <If when={recoveryCopyStatus()}><Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("recovery.copied")}</Text></If>
                  <FresnicaButton label={t("common.done")} onPress={closeRecovery} />
                </View>
              )}
            </If>
            <If when={sheetMsg()}>{m => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
          </View>
        </If>
      </BottomSheet>

      {/* Add Signing Key Sheet */}
      <BottomSheet
        sensitive={true}
        open={attachOpen()}
        title={t("account.addSigningKey")}
        onClose={() => {
          attachMaterial.set("");
          attachMnemonicPassphrase.set("");
          attachMnemonicIndex.set("0");
          attachMnemonicLanguage.set("");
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
          <If when={attachKind() === "mnemonic"}>
            <View style={{ gap: 10 }}>
              <FieldInput
                label={t("accounts.add.import.mnemonicPassphrase")}
                placeholder={t("accounts.add.import.mnemonicPassphrasePlaceholder")}
                value={attachMnemonicPassphrase()}
                masked={true}
                onChange={(v) => attachMnemonicPassphrase.set(v)}
              />
              <FieldInput
                label={t("accounts.add.import.mnemonicIndex")}
                placeholder="0"
                value={attachMnemonicIndex()}
                onChange={(v) => attachMnemonicIndex.set(v)}
              />
              <FieldInput
                label={t("accounts.add.import.mnemonicLanguage")}
                placeholder={t("accounts.add.import.mnemonicLanguagePlaceholder")}
                value={attachMnemonicLanguage()}
                onChange={(v) => attachMnemonicLanguage.set(v)}
              />
            </View>
          </If>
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
          if (detachBusy()) return;
          detachPasscode.set("");
          detachBackupAck.set(false);
          detachOpen.set(false);
        }}
      >
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 12, lineHeight: 18, color: appTheme().colors.textSecondary }}>
            {t("accounts.convert.description")}
          </Text>
          <AppSwitchRow
            title={t("accounts.convert.backup")}
            checked={detachBackupAck()}
            disabled={detachBusy()}
            last={true}
            onChange={(checked) => detachBackupAck.set(checked)}
          />
          <FieldInput
            label={t("common.passcode")}
            placeholder="••••••"
            value={detachPasscode()}
            masked={true}
            disabled={detachBusy()}
            onChange={(v) => detachPasscode.set(v)}
          />
          <If when={sheetMsg()}>{(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}</If>
          <FresnicaButton
            label={t("account.convertWatchOnly")}
            variant="danger"
            disabled={detachBusy() || !detachBackupAck() || !detachPasscode()}
            onPress={() => { void handleDetach(); }}
          />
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
