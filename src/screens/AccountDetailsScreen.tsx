import { createStyles as createRecoveryStyles } from "../core/ref/features/security/RecoveryManagement/styles";
import { useThemedStyles } from "../ui/refHostAdapter";
import { surfaceGroupChrome } from "../core/ref/ui/components/Card/surfaceGroupStyles";
import { PendingBackupBadge } from "../core/ref/features/accounts/PendingBackupBadge";
import { AccountDetailsScreen as RefAccountDetailsScreen } from "../core/ref/features/accounts/AccountDetailsScreen";
import { WatchOnlyConversionAction } from "../features/accounts/WatchOnlyConversionAction";
import { nshAccountId } from "../state/security/nshSecurityPorts";
import { prepareConvertAccountToWatchOnly } from "../state/wallet";
import type { AccountRecord } from "../core/ref/capabilities/account/types";
import { exactWallet, type WalletTarget } from "../core/accountManagement";
import { Clipboard, Image, Scroll, Text, View, computed, cleanup, effect, lifecycle, platform, signal } from "nsh";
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
  canUpgradeWatchOnlyAccountFor,
  upgradeWatchOnlyAccountAsync,
  copySecretWithAutoClear,
  canConvertToWatchOnly,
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

  const recoveryStyles = useThemedStyles(createRecoveryStyles);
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

  const handleAttach = async () => {
    const w = targetWallet();
    if (!w) return;
    sheetMsg.set(null);
    try {
      if (attachKind() === "secret") {
        if (checkStellarSecretFormat(attachMaterial()) !== "valid") {
          sheetMsg.set(t("accounts.add.import.invalidSecretFormat"));
          return;
        }
        await upgradeWatchOnlyAccountAsync(w, {
          kind: "secret",
          secret: attachMaterial().trim(),
          appPassphrase: attachPasscode(),
          confirmAppPassphrase: attachProtection.confirmation(),
          shortPassphraseRiskAccepted: attachProtection.shortRiskAccepted(),
        });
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
        await upgradeWatchOnlyAccountAsync(w, {
          kind: "mnemonic",
          mnemonic: attachMaterial().trim(),
          mnemonicPassphrase: attachMnemonicPassphrase(),
          index: parsedIdx,
          language: attachMnemonicLanguage().trim() || undefined,
          appPassphrase: attachPasscode(),
          confirmAppPassphrase: attachProtection.confirmation(),
          shortPassphraseRiskAccepted: attachProtection.shortRiskAccepted(),
        });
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

  const toRefRecord = (w: import("../types").WalletSummary): AccountRecord => ({
    id: nshAccountId(w),
    address: w.address,
    identityKind: w.address.startsWith("C") ? "contract" : "classic",
    networkId: w.network === "testnet" ? "stellar-testnet" : "stellar-mainnet",
    label: walletDisplayName(w),
    sortOrder: 0,
    hidden: Boolean(w.hidden),
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <If when={targetWallet()}>
        {(w) => (
          <RefAccountDetailsScreen
            account={toRefRecord(w())}
            canHide={visibleWallets().length > 1 && !isWalletBackupDeferred(w())}
            protectsLegacyBackup={false}
            active={selectedWallet()?.name === w().name}
            readOnly={isWalletReadOnly(w())}
            recoveryButtonLabel={t("account.revealSecretKey")}
            onSend={
              !w().hidden && w().protected
                ? () => {
                    if (!ensureSelectedTarget()) return;
                    activatePrimaryTab("home");
                    homeStack.setRoutes(["home", "send-form"]);
                  }
                : undefined
            }
            onManageAssets={
              !w().hidden
                ? () => {
                    if (!ensureSelectedTarget()) return;
                    activatePrimaryTab("home");
                    homeStack.setRoutes(["home", "manage-assets"]);
                  }
                : undefined
            }
            onRename={(nextLabel) => {
              labelInput.set(nextLabel);
              const trimmed = nextLabel.trim();
              if (!trimmed) throw securityCodeError("empty-label");
              renameWallet(w().name, trimmed, w());
            }}
            onToggleHidden={() => {
              setWalletHidden(w().name, !w().hidden, w());
            }}
            onDelete={() => {
              const target = { name: w().name, address: w().address, network: w().network };
              if (!removeSelectedWallet(target)) {
                throw new Error(errorBanner() ?? "account-delete-error");
              }
              inspectedWalletName.set(null);
              props.onBack();
            }}
            copyPublicText={async (text) => { await Clipboard.writeText(text); }}
            onCompleteBackup={
              isWalletBackupDeferred(w())
                ? () => resumeTarget.set({ name: w().name, address: w().address })
                : undefined
            }
            onOpenRecovery={
              !isWalletBackupDeferred(w()) && w().protected && canRevealRecoveryMaterial(w())
                ? () => {
                    sheetMsg.set(null);
                    clearRecovery();
                    revealEpoch = backupScreenEpoch();
                    revealOpen.set(true);
                  }
                : undefined
            }
            onUpgradeWatchOnly={
              !isWalletBackupDeferred(w()) && !w().protected && canUpgradeWatchOnlyAccountFor(w())
                ? () => {
                    sheetMsg.set(null);
                    attachOpen.set(true);
                  }
                : undefined
            }
            prepareWatchOnlyConversion={
              !isWalletBackupDeferred(w()) && w().protected && canConvertToWatchOnly(w())
                ? () => {
                    const bound = prepareConvertAccountToWatchOnly(w());
                    return async (input) => {
                      await bound.execute({
                        passcode: input.passphrase,
                        backupAcknowledged: input.backupAcknowledged,
                        signal: input.signal,
                      });
                    };
                  }
                : undefined
            }
            onConverted={() => undefined}
            onBack={() => {
              inspectedWalletName.set(null);
              props.onBack();
            }}
          />
        )}
      </If>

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
            <View style={recoveryStyles.warningCard}><Text style={recoveryStyles.body}>{t("recovery.warning")}</Text></View>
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
                    <Text style={recoveryStyles.material}>{disclosureCurrent()?.secret ?? ""}</Text>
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
            <If when={sheetMsg()}>{m => <Text style={recoveryStyles.error}>{m()}</Text>}</If>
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
          <FresnicaButton label={t("common.confirm")} disabled={!attachProtection.ready(requiresExistingAppPassphrase())} onPress={() => { void handleAttach(); }} />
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
