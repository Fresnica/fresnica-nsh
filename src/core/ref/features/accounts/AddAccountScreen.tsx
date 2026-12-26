import type { JSX } from "nsh/types";
// Minimal NSH adaptation of ref-mobile src/features/accounts/AddAccountScreen.tsx
// Host differences only: nsh signal/effect/cleanup + refHostAdapter/refAccountHostPrimitives imports.
// Covers all 5 modes (create, derive-hd, import-mnemonic, import-secret, watch-only),
// watchOnlyUpgradeTarget, explicit HD source selection, shared PassphrasePrompt over label step,
// short-passphrase risk reset on edit, mnemonic metadata fields, DraftMnemonicBackup hook,
// and selectionPending retry (NEVER re-creating an already-persisted account).
import { View, signal } from "nsh";

import {
  checkMnemonicWordFormat,
  checkStellarSecretFormat,
  isSupportedMnemonicImportLanguage,
  parseAccountImportIndex,
  type ImportFormatStatus,
} from "../../capabilities/account/accountImportFormat";
import { canDeferMnemonicDraft, findPendingMnemonicDraft } from "../../capabilities/account/pendingMnemonicDraft";
import {
  canUpgradeWatchOnlyAccount,
  commitGeneratedMnemonicDraft,
  prepareGeneratedMnemonicDrafts,
  registerWatchOnlyAccount,
  upgradeWatchOnlyAccount,
  type GeneratedMnemonicDrafts,
  type WatchOnlyUpgradeTarget,
} from "../../capabilities/account/provisionAccount";
import { assessNewProtectionPassphrase } from "../../capabilities/application-security/newPassphrasePolicy";
import { requiresExistingAppPassphrase } from "../../capabilities/application-security/verifyExistingAppPassphrase";
import { AppIcon, type AppIconName } from "../../../../ui/icons";
import {
  Card,
  CenteredPageHeader,
  NativeButton,
  PassphrasePrompt,
  Pressable,
  RefButton,
  RefField,
  Screen,
  ScrollView,
  SelectField,
  SensitiveField,
  type SensitiveTextInputHandle,
  RefText as Text,
} from "../../../../ui/refAccountHostPrimitives";
import {
  StyleSheet,
  createReviewAuthorization,
  useAppTheme,
  useLocalization,
  useThemedStyles,
  type PassphraseInputHandle,
  type RefHolder,
} from "../../../../ui/refHostAdapter";
import type { FresnicaAppTheme } from "../../../../ui/theme";
import type { OnboardingProvisioningDependencies } from "../onboarding/runOnboardingProvisioning";
import {
  deriveExistingWalletAccount,
  listExistingWalletHdSourceCandidates,
  stellarHdPath,
} from "./deriveExistingWalletAccount";
import { importExistingWalletAccount, type ExistingWalletImportInput } from "./importExistingWalletAccount";

export type AddAccountMode = "create" | "derive-hd" | "import-mnemonic" | "import-secret" | "watch-only";

export type CreatedState = Readonly<{
  accountId: string;
  signerId: string;
  selectionPending?: true;
}>;

export type AddAccountScreenProps = Readonly<{
  dependencies: OnboardingProvisioningDependencies;
  watchOnlyUpgradeTarget?: WatchOnlyUpgradeTarget;
  initialMode?: AddAccountMode;
  onCreatedAccountReady: (accountId: string) => void | Promise<void>;
  onAccountPersisted: () => void;
  onWatchOnlyComplete: () => void;
  onCancel: () => void;
  onDraftsPrepared?: (drafts: GeneratedMnemonicDrafts, label: string) => void;
  renderBackupView?: (ctx: {
    drafts: GeneratedMnemonicDrafts;
    disabled: boolean;
    error?: string;
    onBack: () => void;
    onCommit: (
      language: keyof GeneratedMnemonicDrafts,
      count: "12" | "24",
      later: boolean,
    ) => Promise<boolean>;
  }) => JSX.Element;
}>;

export function AddAccountScreen(props: AddAccountScreenProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const theme = useAppTheme();

  const mode = signal<AddAccountMode | undefined>(props.initialMode);
  const label = signal("");
  const generationOpen = signal(false);
  const generatingMnemonic = signal(false);
  const preparedDrafts = signal<GeneratedMnemonicDrafts | undefined>(undefined);
  const address = signal("");
  const busy = signal(false);
  const secretFormat = signal<ImportFormatStatus>("empty");
  const mnemonicFormat = signal<ImportFormatStatus>("empty");
  const mnemonicIndex = signal("0");
  const mnemonicLanguage = signal("");
  // B20 invariant: NEVER default HD source to first candidate; require explicit selection!
  const hdSourceSignerId = signal("");
  const hdIndex = signal("1");
  const created = signal<CreatedState | undefined>(undefined);
  const error = signal<string | undefined>(undefined);

  const secretInput: RefHolder<SensitiveTextInputHandle> = { current: null };
  const mnemonicInput: RefHolder<SensitiveTextInputHandle> = { current: null };
  const mnemonicPassphraseInput: RefHolder<SensitiveTextInputHandle> = { current: null };
  const passphraseInput: RefHolder<SensitiveTextInputHandle> = { current: null };
  const confirmationInput: RefHolder<SensitiveTextInputHandle> = { current: null };
  const currentPassphraseInput: RefHolder<PassphraseInputHandle> = { current: null };

  const currentPassphrasePresent = signal(false);
  const { ticket, open, clear: clearAuthorization, owns: ownsAuthorization } = createReviewAuthorization(
    currentPassphraseInput,
    (v) => currentPassphrasePresent.set(v),
  );

  let pendingAuthorization:
    | {
        sourceIsCurrent: () => boolean;
        submit: (passphrase: string) => Promise<void>;
      }
    | undefined;

  const shortRiskAccepted = signal(false);
  const passphraseAssessment = signal(assessNewProtectionPassphrase(""));
  const confirmationMatches = signal(false);

  const hdSourceCandidates = () => listExistingWalletHdSourceCandidates(props.dependencies);
  const requiresCurrentPassphrase = () => requiresExistingAppPassphrase(props.dependencies.repository);
  const newPassphraseReady = () =>
    !passphraseAssessment().rejection &&
    (passphraseAssessment().meetsMinimum || shortRiskAccepted()) &&
    confirmationMatches();

  const closePassphrasePrompt = () => {
    pendingAuthorization = undefined;
    clearAuthorization();
  };

  const invalidatePromptOnEdit = () => {
    if (pendingAuthorization) closePassphrasePrompt();
  };

  const clearOwnedMaterial = () => {
    pendingAuthorization = undefined;
    clearAuthorization();
    for (const ref of [secretInput, mnemonicInput, mnemonicPassphraseInput, passphraseInput, confirmationInput]) {
      ref.current?.clear(false);
    }
    preparedDrafts.set(undefined);
    generatingMnemonic.set(false);
    secretFormat.set("empty");
    mnemonicFormat.set("empty");
    passphraseAssessment.set(assessNewProtectionPassphrase(""));
    confirmationMatches.set(false);
    shortRiskAccepted.set(false);
    error.set(undefined);
  };

  const chooseMode = (next: AddAccountMode) => {
    if (busy() || ticket() !== undefined) return;
    error.set(undefined);
    mode.set(next);
    generationOpen.set(false);
    hdSourceSignerId.set("");
  };

  const backToChoices = () => {
    if (busy() || ticket() !== undefined) return;
    clearOwnedMaterial();
    mode.set(undefined);
    generationOpen.set(false);
  };

  const backToCreateLabel = () => {
    if (busy() || ticket() !== undefined) return;
    clearOwnedMaterial();
    generationOpen.set(false);
  };

  const consumeProtection = (currentPassphrase?: string) => {
    if (currentPassphrase !== undefined) return { appPassphrase: currentPassphrase };
    return {
      appPassphrase: passphraseInput.current?.consume() ?? "",
      confirmAppPassphrase: confirmationInput.current?.consume() ?? "",
      shortPassphraseRiskAccepted: shortRiskAccepted(),
    };
  };

  const currentImportFormatIsValid = () => {
    if (mode() === "import-secret") {
      return checkStellarSecretFormat(secretInput.current?.read() ?? "") === "valid";
    }
    if (mode() === "import-mnemonic") {
      return (
        checkMnemonicWordFormat(mnemonicInput.current?.read() ?? "") === "valid" &&
        parseAccountImportIndex(mnemonicIndex()) !== undefined &&
        isSupportedMnemonicImportLanguage(mnemonicLanguage())
      );
    }
    return true;
  };

  const submitCreate = async (currentPassphrase?: string) => {
    if (busy()) return;
    busy.set(true);
    generatingMnemonic.set(true);
    error.set(undefined);
    const protection = consumeProtection(currentPassphrase);
    try {
      const drafts = await prepareGeneratedMnemonicDrafts(
        props.dependencies,
        {
          networkId: props.dependencies.networkId,
          label: label(),
          ...protection,
        },
        () => undefined,
      );
      closePassphrasePrompt();
      preparedDrafts.set(drafts);
      props.onDraftsPrepared?.(drafts, label());
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : String(caught);
      if (!msg.includes("invalid-passcode")) closePassphrasePrompt();
      error.set(readableError(caught, t("accounts.add.error")));
    } finally {
      generatingMnemonic.set(false);
      busy.set(false);
    }
  };

  const submitImport = async (currentPassphrase?: string) => {
    const m = mode();
    if ((m !== "import-mnemonic" && m !== "import-secret") || !currentImportFormatIsValid() || busy()) return;
    busy.set(true);
    const protection = consumeProtection(currentPassphrase);
    const secret = secretInput.current?.consume() ?? "";
    const mnemonic = mnemonicInput.current?.consume() ?? "";
    const mnemonicPassphrase = mnemonicPassphraseInput.current?.consume() ?? "";
    error.set(undefined);
    let savedId: string | undefined;
    try {
      const parsedIdx = parseAccountImportIndex(mnemonicIndex()) ?? 0;
      const input: ExistingWalletImportInput =
        m === "import-secret"
          ? { kind: "secret", secret, ...protection, label: label() }
          : {
              kind: "mnemonic",
              mnemonic,
              mnemonicPassphrase,
              index: parsedIdx,
              ...(mnemonicLanguage().trim() ? { language: mnemonicLanguage().trim() } : {}),
              ...protection,
              label: label(),
            };
      const account = props.watchOnlyUpgradeTarget
        ? await upgradeWatchOnlyAccount(props.dependencies, props.watchOnlyUpgradeTarget, input, () => {
            if (props.dependencies.networkId !== props.watchOnlyUpgradeTarget!.networkId) {
              throw new Error("watch-only-upgrade-unavailable");
            }
          })
        : (await importExistingWalletAccount(props.dependencies, input)).account;
      savedId = account.account.id;
      props.onAccountPersisted();
      await props.onCreatedAccountReady(account.account.id);
    } catch (caught) {
      if (savedId) {
        created.set({ accountId: savedId, signerId: "", selectionPending: true });
        error.set(t("accounts.add.defaultError"));
      } else {
        error.set(readableError(caught, t("accounts.add.error")));
      }
    } finally {
      busy.set(false);
    }
  };

  const submitHdDerive = async (appPassphrase: string) => {
    if (mode() !== "derive-hd" || busy()) return;
    const idx = parseAccountImportIndex(hdIndex());
    if (idx === undefined) return;
    busy.set(true);
    error.set(undefined);
    let savedId: string | undefined;
    try {
      const result = await deriveExistingWalletAccount(props.dependencies, {
        sourceSignerId: hdSourceSignerId(),
        index: idx,
        appPassphrase,
        label: label(),
      });
      savedId = result.account.account.id;
      closePassphrasePrompt();
      props.onAccountPersisted();
      await props.onCreatedAccountReady(result.account.account.id);
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : String(caught);
      if (savedId) {
        closePassphrasePrompt();
        created.set({ accountId: savedId, signerId: "", selectionPending: true });
        error.set(t("accounts.add.defaultError"));
      } else {
        if (!msg.includes("invalid-passcode")) closePassphrasePrompt();
        error.set(readableError(caught, t("accounts.add.deriveHd.error")));
      }
    } finally {
      busy.set(false);
    }
  };

  const submitWatchOnly = async () => {
    if (busy()) return;
    busy.set(true);
    error.set(undefined);
    try {
      await registerWatchOnlyAccount(props.dependencies, {
        address: address(),
        label: label(),
        networkId: props.dependencies.networkId,
      });
      props.onWatchOnlyComplete();
    } catch (caught) {
      error.set(readableError(caught, t("accounts.add.error")));
    } finally {
      busy.set(false);
    }
  };

  const saveNewBackup = async (
    language: keyof GeneratedMnemonicDrafts,
    count: "12" | "24",
    later: boolean,
  ): Promise<boolean> => {
    const drafts = preparedDrafts();
    const draft = drafts?.[language]?.[count];
    if (!draft || busy()) return false;
    busy.set(true);
    error.set(undefined);
    let saved: Awaited<ReturnType<typeof commitGeneratedMnemonicDraft>> | undefined;
    try {
      saved = await commitGeneratedMnemonicDraft(
        props.dependencies,
        draft,
        props.dependencies.networkId,
        () => undefined,
        later ? "deferred" : "confirmed",
      );
      preparedDrafts.set(undefined);
      await props.onCreatedAccountReady(saved.account.id);
      return true;
    } catch (caught) {
      if (saved) {
        created.set({ accountId: saved.account.id, signerId: saved.signer.id, selectionPending: true });
        error.set(t("accounts.add.defaultError"));
      } else {
        error.set(readableError(caught, t("accounts.add.error")));
      }
      return saved !== undefined;
    } finally {
      busy.set(false);
    }
  };

  const retryCreatedSelection = async (accountId: string) => {
    if (busy()) return;
    busy.set(true);
    error.set(undefined);
    try {
      await props.onCreatedAccountReady(accountId);
    } catch {
      error.set(t("accounts.add.defaultError"));
    } finally {
      busy.set(false);
    }
  };

  const continueToGeneration = () => {
    if (busy() || ticket() !== undefined || pendingAuthorization) return;
    error.set(undefined);
    if (!requiresCurrentPassphrase()) {
      generationOpen.set(true);
      return;
    }
    pendingAuthorization = { sourceIsCurrent: () => true, submit: submitCreate };
    open();
  };

  const beginProtectedAction = () => {
    const m = mode();
    const isMnemonic = m === "import-mnemonic";
    const isSecret = m === "import-secret";
    const isHd = m === "derive-hd";
    const reqExisting = requiresCurrentPassphrase();
    const protectionOk = isHd ? reqExisting : reqExisting || newPassphraseReady();
    if (busy() || pendingAuthorization || !protectionOk || !currentImportFormatIsValid()) return;
    const submit = isMnemonic || isSecret ? submitImport : submitCreate;
    if (!reqExisting) {
      if (!isHd) void submit();
      return;
    }
    const hdIdx = parseAccountImportIndex(hdIndex());
    const record = isHd ? props.dependencies.repository.getSigner(hdSourceSignerId()) : undefined;
    const source = record && { id: record.id, publicKey: record.publicKey, envelopeJson: record.envelopeJson };
    if (
      isHd &&
      (hdIdx === undefined ||
        !source?.envelopeJson ||
        !hdSourceCandidates().some((c) => c.signerId === source.id))
    ) {
      return;
    }
    pendingAuthorization = {
      sourceIsCurrent: () => {
        if (props.watchOnlyUpgradeTarget) {
          return (
            props.dependencies.networkId === props.watchOnlyUpgradeTarget.networkId &&
            canUpgradeWatchOnlyAccount(props.dependencies.repository, props.watchOnlyUpgradeTarget)
          );
        }
        if (!source) return true;
        const current = props.dependencies.repository.getSigner(source.id);
        return (
          current?.publicKey === source.publicKey &&
          current.envelopeJson === source.envelopeJson &&
          listExistingWalletHdSourceCandidates(props.dependencies).some((c) => c.signerId === source.id)
        );
      },
      submit: isHd ? submitHdDerive : submit,
    };
    error.set(undefined);
    open();
  };

  const confirmProtectedAction = async () => {
    if (!ownsAuthorization(ticket()) || busy()) return;
    const action = pendingAuthorization;
    if (!action || !requiresCurrentPassphrase()) {
      closePassphrasePrompt();
      return;
    }
    if (!action.sourceIsCurrent()) {
      closePassphrasePrompt();
      error.set(t(props.watchOnlyUpgradeTarget ? "accounts.upgrade.unavailable" : "accounts.add.deriveHd.error"));
      return;
    }
    const passphrase = currentPassphraseInput.current?.consume();
    if (!passphrase) return;
    const m = mode();
    if (m === "import-mnemonic" || m === "import-secret") closePassphrasePrompt();
    await action.submit(passphrase);
  };

  const dismissAuthorization = () => {
    if (!ownsAuthorization(ticket())) return;
    error.set(undefined);
    closePassphrasePrompt();
  };

  const upgradeAvailable = () =>
    !props.watchOnlyUpgradeTarget ||
    (props.dependencies.networkId === props.watchOnlyUpgradeTarget.networkId &&
      canUpgradeWatchOnlyAccount(props.dependencies.repository, props.watchOnlyUpgradeTarget));

  const authorizationPrompt = () => (
    <PassphrasePrompt
      verification
      description={mode() === "create" ? t("accounts.add.create.existingPassphraseIntro") : undefined}
      error={ticket() !== undefined ? error() : undefined}
      visible={ticket() !== undefined}
      inputRef={currentPassphraseInput}
      busy={busy()}
      hasValue={currentPassphrasePresent()}
      onPresenceChange={(v) => currentPassphrasePresent.set(v)}
      onConfirm={confirmProtectedAction}
      onCancel={dismissAuthorization}
      onExpire={dismissAuthorization}
    />
  );

  // Selection-pending retry screen: NEVER re-creates an already-persisted wallet!
  return (
    <If
      when={created()?.selectionPending}
      else={
        <If
          when={preparedDrafts() && props.renderBackupView}
          else={
            <If
              when={!upgradeAvailable() && !busy()}
              else={
                <If
                  when={!mode()}
                  else={
                    <If
                      when={mode() === "watch-only"}
                      else={
                        <If
                          when={mode() === "create" && (!generationOpen() || requiresCurrentPassphrase())}
                          else={
                            <FlowShell
                              title={
                                mode() === "create"
                                  ? t("accounts.add.newPassphrase")
                                  : mode() === "import-mnemonic"
                                    ? t("accounts.add.importMnemonic.title")
                                    : mode() === "import-secret"
                                      ? t("accounts.add.importSecret.title")
                                      : mode() === "derive-hd"
                                        ? t("accounts.add.deriveHd.title")
                                        : t("accounts.add.create.title")
                              }
                              onBack={mode() === "create" ? backToCreateLabel : backToChoices}
                              backDisabled={busy() || ticket() !== undefined}
                            >
                              <View style={styles.formContent}>
                                <If
                                  when={props.watchOnlyUpgradeTarget}
                                  else={
                                    <Text style={styles.description}>
                                      {mode() === "import-mnemonic"
                                        ? t("accounts.add.importMnemonic.intro")
                                        : mode() === "import-secret"
                                          ? t("accounts.add.importSecret.intro")
                                          : mode() === "derive-hd"
                                            ? t("accounts.add.deriveHd.intro")
                                            : t("accounts.add.create.newPassphraseIntro")}
                                    </Text>
                                  }
                                >
                                  {(target) => (
                                    <View style={styles.pathBox}>
                                      <Text style={styles.pathLabel}>{t("accounts.upgrade.address")}</Text>
                                      <Text selectable style={styles.pathValue}>{target().address}</Text>
                                    </View>
                                  )}
                                </If>
                                <Card inset={false} style={styles.formCard}>
                                  <If when={mode() !== "create" && !props.watchOnlyUpgradeTarget}>
                                    <RefField
                                      label={t("accounts.add.label")}
                                      value={label()}
                                      onChangeText={(v) => {
                                        invalidatePromptOnEdit();
                                        label.set(v);
                                      }}
                                      placeholder={t("accounts.add.labelPlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                    />
                                  </If>
                                  <If when={mode() === "import-secret"}>
                                    <SensitiveField
                                      label={t("accounts.add.import.secret")}
                                      inputRef={secretInput}
                                      onTextChange={(v) => {
                                        invalidatePromptOnEdit();
                                        secretFormat.set(checkStellarSecretFormat(v));
                                      }}
                                      fieldError={
                                        secretFormat() === "invalid"
                                          ? t("accounts.add.import.invalidSecretFormat")
                                          : undefined
                                      }
                                      placeholder={t("accounts.add.import.secretPlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                      secureTextEntry
                                    />
                                  </If>
                                  <If when={mode() === "derive-hd"}>
                                    <SelectField
                                      appearance="form"
                                      label={t("accounts.add.deriveHd.source")}
                                      placeholder={t("accounts.add.deriveHd.chooseSource")}
                                      value={hdSourceSignerId()}
                                      options={hdSourceCandidates().map((c) => ({
                                        value: c.signerId,
                                        label: c.accountLabel,
                                        description: c.signerPublicKey,
                                        accessibilityLabel: `${c.accountLabel}: ${c.signerPublicKey}`,
                                      }))}
                                      disabled={busy() || ticket() !== undefined}
                                      onValueChange={(v) => {
                                        invalidatePromptOnEdit();
                                        hdSourceSignerId.set(v);
                                      }}
                                    />
                                    <RefField
                                      label={t("accounts.add.deriveHd.index")}
                                      value={hdIndex()}
                                      onChangeText={(v) => {
                                        invalidatePromptOnEdit();
                                        hdIndex.set(v);
                                      }}
                                      placeholder="1"
                                      editable={!busy() && ticket() === undefined}
                                      keyboardType="number-pad"
                                    />
                                    <View style={styles.pathBox}>
                                      <Text style={styles.pathLabel}>{t("accounts.add.deriveHd.path")}</Text>
                                      <Text selectable style={styles.pathValue}>
                                        {parseAccountImportIndex(hdIndex()) !== undefined
                                          ? stellarHdPath(parseAccountImportIndex(hdIndex())!)
                                          : t("accounts.add.deriveHd.invalidPath")}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={mode() === "import-mnemonic"}>
                                    <SensitiveField
                                      label={t("accounts.add.import.mnemonic")}
                                      inputRef={mnemonicInput}
                                      onTextChange={(v) => {
                                        invalidatePromptOnEdit();
                                        mnemonicFormat.set(checkMnemonicWordFormat(v));
                                      }}
                                      fieldError={
                                        mnemonicFormat() === "invalid"
                                          ? t("accounts.add.import.invalidMnemonicFormat")
                                          : undefined
                                      }
                                      placeholder={t("accounts.add.import.mnemonicPlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                      multiline
                                    />
                                    <SensitiveField
                                      label={t("accounts.add.import.mnemonicPassphrase")}
                                      inputRef={mnemonicPassphraseInput}
                                      onTextChange={invalidatePromptOnEdit}
                                      placeholder={t("accounts.add.import.mnemonicPassphrasePlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                      secureTextEntry
                                    />
                                    <RefField
                                      label={t("accounts.add.import.mnemonicIndex")}
                                      fieldError={
                                        parseAccountImportIndex(mnemonicIndex()) === undefined
                                          ? t("accounts.add.import.invalidIndex")
                                          : undefined
                                      }
                                      value={mnemonicIndex()}
                                      onChangeText={(v) => {
                                        invalidatePromptOnEdit();
                                        mnemonicIndex.set(v);
                                      }}
                                      placeholder="0"
                                      editable={!busy() && ticket() === undefined}
                                      keyboardType="number-pad"
                                    />
                                    <RefField
                                      label={t("accounts.add.import.mnemonicLanguage")}
                                      fieldError={
                                        !isSupportedMnemonicImportLanguage(mnemonicLanguage())
                                          ? t("accounts.add.import.invalidMnemonicLanguage")
                                          : undefined
                                      }
                                      value={mnemonicLanguage()}
                                      onChangeText={(v) => {
                                        invalidatePromptOnEdit();
                                        mnemonicLanguage.set(v);
                                      }}
                                      placeholder={t("accounts.add.import.mnemonicLanguagePlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                    />
                                  </If>
                                  <If when={!requiresCurrentPassphrase() && mode() !== "derive-hd"}>
                                    <SensitiveField
                                      label={t("accounts.add.newPassphrase")}
                                      inputRef={passphraseInput}
                                      onTextChange={(v) => {
                                        passphraseAssessment.set(assessNewProtectionPassphrase(v));
                                        confirmationMatches.set(!!v && v === confirmationInput.current?.read());
                                        shortRiskAccepted.set(false);
                                      }}
                                      placeholder={t("accounts.add.newPassphrasePlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                      secureTextEntry
                                    />
                                    <SensitiveField
                                      label={t("accounts.add.confirmPassphrase")}
                                      inputRef={confirmationInput}
                                      onTextChange={(v) =>
                                        confirmationMatches.set(!!v && v === passphraseInput.current?.read())
                                      }
                                      placeholder={t("accounts.add.confirmPassphrasePlaceholder")}
                                      editable={!busy() && ticket() === undefined}
                                      secureTextEntry
                                    />
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                      {t("passphrase.policy.recommendation")}
                                    </Text>
                                    <If when={passphraseAssessment().rejection === "numeric-only"}>
                                      <Text style={styles.error}>{t("passphrase.policy.numeric-only")}</Text>
                                    </If>
                                    <If when={passphraseAssessment().rejection === "predictable"}>
                                      <Text style={styles.error}>{t("passphrase.policy.predictable")}</Text>
                                    </If>
                                    <If
                                      when={
                                        !passphraseAssessment().rejection &&
                                        !passphraseAssessment().meetsMinimum
                                      }
                                    >
                                      <Pressable
                                        accessibilityRole="checkbox"
                                        accessibilityState={{ checked: shortRiskAccepted(), disabled: busy() }}
                                        disabled={busy()}
                                        onPress={() => shortRiskAccepted.set(!shortRiskAccepted())}
                                        style={{ paddingVertical: 6 }}
                                      >
                                        <Text style={{ fontSize: 12, color: theme.colors.textPrimary }}>
                                          {(shortRiskAccepted() ? "☑ " : "☐ ") +
                                            t("passphrase.policy.shortRiskAccept")}
                                        </Text>
                                      </Pressable>
                                    </If>
                                  </If>
                                </Card>
                                <If when={error() && ticket() === undefined}>
                                  <Text role="alert" style={styles.error}>{error()!}</Text>
                                </If>
                                <RefButton
                                  disabled={
                                    busy() ||
                                    ticket() !== undefined ||
                                    (mode() === "derive-hd"
                                      ? !requiresCurrentPassphrase() ||
                                        hdSourceSignerId().length === 0 ||
                                        parseAccountImportIndex(hdIndex()) === undefined
                                      : (!requiresCurrentPassphrase() && !newPassphraseReady()) ||
                                        !currentImportFormatIsValid())
                                  }
                                  label={t(
                                    mode() === "create"
                                      ? "accounts.add.create.next"
                                      : props.watchOnlyUpgradeTarget
                                        ? "accounts.upgrade.action"
                                        : mode() === "import-mnemonic"
                                          ? "accounts.add.importMnemonic.action"
                                          : mode() === "import-secret"
                                            ? "accounts.add.importSecret.action"
                                            : "accounts.add.deriveHd.action",
                                  )}
                                  loading={busy()}
                                  onPress={beginProtectedAction}
                                />
                              </View>
                              {authorizationPrompt()}
                            </FlowShell>
                          }
                        >
                          <FlowShell
                            title={t("accounts.add.create.title")}
                            onBack={backToChoices}
                            backDisabled={busy() || ticket() !== undefined}
                          >
                            <View style={styles.formContent}>
                              <Card inset={false} style={styles.formCard}>
                                <RefField
                                  label={t("accounts.add.label")}
                                  value={label()}
                                  onChangeText={(v) => {
                                    invalidatePromptOnEdit();
                                    label.set(v);
                                  }}
                                  placeholder={t("accounts.add.labelPlaceholder")}
                                  editable={!busy() && ticket() === undefined}
                                />
                              </Card>
                              <If when={error() && ticket() === undefined}>
                                <Text role="alert" style={styles.error}>{error()!}</Text>
                              </If>
                              <RefButton
                                label={t("accounts.add.create.next")}
                                onPress={continueToGeneration}
                                disabled={busy() || ticket() !== undefined}
                              />
                            </View>
                            {authorizationPrompt()}
                          </FlowShell>
                        </If>
                      }
                    >
                      <FlowShell
                        title={t("accounts.add.watchOnly.title")}
                        onBack={backToChoices}
                        backDisabled={busy()}
                      >
                        <View style={styles.formContent}>
                          <Card inset={false} style={styles.formCard}>
                            <RefField
                              label={t("accounts.add.label")}
                              value={label()}
                              onChangeText={(v) => label.set(v)}
                              placeholder={t("accounts.add.labelPlaceholder")}
                              editable={!busy()}
                            />
                            <RefField
                              label={t("accounts.add.watchOnly.address")}
                              value={address()}
                              onChangeText={(v) => address.set(v)}
                              placeholder="G..."
                              editable={!busy()}
                            />
                          </Card>
                          <If when={error()}>
                            <Text role="alert" style={styles.error}>{error()!}</Text>
                          </If>
                          <RefButton
                            label={t("accounts.add.watchOnly.action")}
                            loading={busy()}
                            disabled={busy() || address().trim().length === 0}
                            onPress={submitWatchOnly}
                          />
                        </View>
                      </FlowShell>
                    </If>
                  }
                >
                  <FlowShell
                    title={t(props.watchOnlyUpgradeTarget ? "accounts.upgrade.title" : "accounts.add.title")}
                    onBack={() => {
                      clearOwnedMaterial();
                      props.onCancel();
                    }}
                    backDisabled={busy()}
                  >
                    <View style={styles.formContent}>
                      <If when={props.watchOnlyUpgradeTarget}>
                        {(target) => (
                          <View style={styles.pathBox}>
                            <Text style={styles.pathLabel}>{t("accounts.upgrade.address")}</Text>
                            <Text selectable style={styles.pathValue}>{target().address}</Text>
                          </View>
                        )}
                      </If>
                      <Card inset={false}>
                        <If when={!props.watchOnlyUpgradeTarget}>
                          <ChoiceButton
                            icon="plus"
                            title={t("accounts.add.create.title")}
                            subtitle={t("accounts.add.create.subtitle")}
                            onPress={() => chooseMode("create")}
                          />
                        </If>
                        <ChoiceButton
                          icon="fileText"
                          title={t("accounts.add.importMnemonic.title")}
                          subtitle={t("accounts.add.importMnemonic.subtitle")}
                          onPress={() => chooseMode("import-mnemonic")}
                        />
                        <ChoiceButton
                          icon="keyRound"
                          last={!!props.watchOnlyUpgradeTarget}
                          title={t("accounts.add.importSecret.title")}
                          subtitle={t("accounts.add.importSecret.subtitle")}
                          onPress={() => chooseMode("import-secret")}
                        />
                        <If when={!props.watchOnlyUpgradeTarget}>
                          <ChoiceButton
                            icon="gitFork"
                            title={t("accounts.add.deriveHd.title")}
                            subtitle={
                              hdSourceCandidates().length > 0
                                ? t("accounts.add.deriveHd.subtitle")
                                : t("accounts.add.deriveHd.unavailableSubtitle")
                            }
                            disabled={hdSourceCandidates().length === 0}
                            onPress={() => chooseMode("derive-hd")}
                          />
                          <ChoiceButton
                            icon="eye"
                            last
                            title={t("accounts.add.watchOnly.title")}
                            subtitle={t("accounts.add.watchOnly.subtitle")}
                            onPress={() => chooseMode("watch-only")}
                          />
                        </If>
                      </Card>
                    </View>
                  </FlowShell>
                </If>
              }
            >
              <FlowShell
                title={t("accounts.upgrade.title")}
                onBack={() => {
                  clearOwnedMaterial();
                  props.onCancel();
                }}
              >
                <View style={styles.formContent}>
                  <Text role="alert" style={styles.error}>{t("accounts.upgrade.unavailable")}</Text>
                </View>
              </FlowShell>
            </If>
          }
        >
          {props.renderBackupView!({
            drafts: preparedDrafts()!,
            disabled: busy(),
            error: error(),
            onBack: backToCreateLabel,
            onCommit: saveNewBackup,
          })}
        </If>
      }
    >
      <FlowShell
        title={t("accounts.add.title")}
        onBack={() => {
          clearOwnedMaterial();
          created.set(undefined);
          props.onAccountPersisted();
          props.onCancel();
        }}
        backDisabled={busy()}
      >
        <View style={styles.formContent}>
          <Text role="alert" style={styles.error}>{error() ?? t("accounts.add.defaultError")}</Text>
          <NativeButton
            label={t("balance.cache.retry")}
            disabled={busy()}
            loading={busy()}
            onPress={() => retryCreatedSelection(created()!.accountId)}
          />
        </View>
      </FlowShell>
    </If>
  );
}

function FlowShell(props: {
  title: string;
  onBack: () => void;
  backDisabled?: boolean;
  children?: JSX.Element | JSX.Element[] | null;
}) {
  const { t } = useLocalization();
  return (
    <Screen scrollable={false} contentInset="none">
      <CenteredPageHeader
        compact
        title={props.title}
        backLabel={t("common.back")}
        onBack={props.onBack}
        backDisabled={props.backDisabled}
      />
      <ScrollView keyboardShouldPersistTaps="handled">{props.children}</ScrollView>
    </Screen>
  );
}

function ChoiceButton(props: {
  icon: AppIconName;
  title: string;
  subtitle: string;
  disabled?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  const theme = useAppTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.title}, ${props.subtitle}`}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.choice,
        props.last ? undefined : styles.choiceDivider,
        props.disabled ? styles.choiceDisabled : undefined,
      ]}
    >
      <AppIcon
        name={props.icon}
        size={20}
        color={props.disabled ? theme.colors.textTertiary : theme.colors.textPrimary}
      />
      <View style={styles.choiceText}>
        <Text style={styles.choiceTitle}>{props.title}</Text>
        <Text style={styles.choiceSubtitle}>{props.subtitle}</Text>
      </View>
      <AppIcon name="chevronRight" size={18} color={theme.colors.textTertiary} />
    </Pressable>
  );
}

function readableError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

function createStyles(theme: FresnicaAppTheme) {
  return StyleSheet.create({
    formContent: { padding: 16, gap: 14 },
    formCard: { padding: 14, gap: 12 },
    description: { fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary },
    error: { fontSize: 13, lineHeight: 18, color: theme.colors.negative },
    pathBox: {
      padding: 12,
      borderRadius: 12,
      backgroundColor: theme.colors.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
      gap: 4,
    },
    pathLabel: { fontSize: 11, fontWeight: "600", color: theme.colors.textSecondary },
    pathValue: { fontSize: 12, color: theme.colors.textPrimary },
    choice: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 14,
    },
    choiceDivider: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    choiceDisabled: { opacity: 0.45 },
    choiceText: { flex: 1, gap: 2 },
    choiceTitle: { fontSize: 15, fontWeight: "600", color: theme.colors.textPrimary },
    choiceSubtitle: { fontSize: 12, color: theme.colors.textSecondary },
  });
}
