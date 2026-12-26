import { securityCodeError } from "../core/securityPolicy";
import { QrScannerSheet } from "../ui/QrScannerSheet";
import { nshAccountId } from "../state/security/nshSecurityPorts";
import { Scroll, Text, View, cleanup, effect, lifecycle, signal, untracked } from "nsh";
import { t } from "../i18n";
import {
  appTheme,
  DEFAULT_NEW_MNEMONIC_WORD_COUNT,
  type NewMnemonicWordCount,
  deriveExistingWalletAsync,
  discardGeneratedMnemonicDraftSession,
  generatedMnemonicDraftSession,
  importExistingWalletAsync,
  listHdSourceCandidates,
  network,
  prepareGeneratedMnemonicDraftsAsync,
  registerWatchOnlyAccountAsync,
  showNetworkBadge,
  networkBadgeLabel,
  stellarHdPath,
  wallets,
  requiresExistingAppPassphrase,
} from "../state/wallet";
import {
  checkMnemonicWordFormat,
  checkStellarSecretFormat,
  isSupportedMnemonicImportLanguage,
  parseAccountImportIndex,
} from "../core/ref/capabilities/account/accountImportFormat";
import {
  AppBrandMark,
  AppIcon,
  BottomSheet,
  FieldInput,
  IconButton,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  ListRow,
  SectionTitle,
  SegmentedControl,
  SettingsIconTile,
  StatusPill,
  SubpageHeader,
  type AppIconName,
} from "../ui/components";

import { AppPassphraseFields, createAppPassphraseFields } from "../ui/AppPassphraseFields";
import { GeneratedWalletBackup } from "./GeneratedWalletBackup";
import { AddAccountScreen as RefAddAccountScreen } from "../core/ref/features/accounts/AddAccountScreen";
import { getExistingWalletProvisioningDependencies, getLastCommittedExistingWalletKey, retrySelectCommittedWallet } from "../state/wallet";

type AddMethod = "create" | "derive" | "phrase" | "import" | "watch" | null;

function SecurityNote(props: { icon: AppIconName; text: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: appTheme().colors.surfaceMuted,
      }}
    >
      <AppIcon name={props.icon} size={17} color={appTheme().colors.primary} strokeWidth={2} />
      <Text
        style={{
          flex: 1,
          fontSize: 12,
          lineHeight: 17,
          color: appTheme().colors.textSecondary,
        }}
      >
        {props.text}
      </Text>
    </View>
  );
}

export function OnboardingScreen(props: {
  embedded?: boolean;
  onBack?: () => void;
  onDone?: () => void;
}) {
  if (!props.embedded && wallets().length > 0) {
    const deps = getExistingWalletProvisioningDependencies();
    return (
      <RefAddAccountScreen
        dependencies={deps}
        onAccountPersisted={() => undefined}
        onWatchOnlyComplete={() => props.onDone?.()}
        onCreatedAccountReady={async (accountId) => {
          const ok = (await retrySelectCommittedWallet(accountId)) || (getLastCommittedExistingWalletKey() !== null && (await retrySelectCommittedWallet(getLastCommittedExistingWalletKey()!)));
          if (!ok) throw securityCodeError("account-selection-failed");
          props.onDone?.();
        }}
        onCancel={() => props.onBack?.()}
      />
    );
  }
  const method = signal<AddMethod>(null);
  const importScan = signal<"phrase" | "import" | null>(null);
  const invalidScan = signal<"phrase" | "import" | null>(null);
  const scanAction = (field: "phrase" | "import") => (
    <IconButton accessibilityLabel={t("common.scanQr")} icon="scanLine" onPress={() => {
      invalidScan.set(null);
      importScan.set(field);
    }} />
  );
  const acceptImportScan = (raw: string) => {
    const field = importScan();
    if (!field || method() !== field) return;
    const value = raw.trim();
    if (field === "import") {
      if (checkStellarSecretFormat(value) !== "valid") { invalidScan.set(field); return; }
      secretInput.set(value);
    } else {
      if (checkMnemonicWordFormat(value) !== "valid") {
        invalidScan.set(field);
        return;
      }
      phraseInput.set(value.normalize("NFKD").split(/\p{White_Space}+/u).filter(Boolean).join(" "));
    }
    invalidScan.set(null);
  };
  const labelInput = signal("");
  const addressInput = signal("");
  const phraseInput = signal("");
  const secretInput = signal("");
  const protection = createAppPassphraseFields();
  const passcodeInput = protection.value;
  const hdIndexInput = signal("1");
  const hdSourceSignerId = signal<string>("");
  const mnemonicPassphraseInput = signal("");
  const mnemonicIndexInput = signal("0");
  const mnemonicLanguageInput = signal("");
  const mnemonicWordCount = signal<NewMnemonicWordCount>(DEFAULT_NEW_MNEMONIC_WORD_COUNT);
  const ownedSessionId = signal<string | null>(null);
  const busy = signal(false);
  const activeSessionId = () => {
    const current = generatedMnemonicDraftSession();
    return current && current.sessionId === ownedSessionId() ? current.sessionId : null;
  };
  const discard = () => {
    const id = untracked(ownedSessionId);
    if (id) discardGeneratedMnemonicDraftSession(id);
    ownedSessionId.set(null);
  };
  cleanup(discard);

  effect(() => {
    if (lifecycle() === "background") queueMicrotask(() => {
      if (lifecycle() === "background") {protection.reset();phraseInput.set("");secretInput.set("");importScan.set(null);}
    });
  });
  cleanup(protection.reset);
  const resetInputs = () => {
    labelInput.set("");
    addressInput.set("");
    importScan.set(null);
    invalidScan.set(null);
    phraseInput.set("");
    secretInput.set("");
    mnemonicPassphraseInput.set("");
    mnemonicIndexInput.set("0");
    mnemonicLanguageInput.set("");
    hdSourceSignerId.set("");
    protection.reset();
    mnemonicWordCount.set(DEFAULT_NEW_MNEMONIC_WORD_COUNT);
  };

  const finish = () => {
    resetInputs();
    method.set(null);
    props.onDone?.();
  };

  const methodTitle = () => {
    const m = method();
    if (m === "create") return t("onboarding.create");
    if (m === "derive") return t("onboarding.deriveExisting");
    if (m === "phrase") return t("onboarding.importPhraseTitle");
    if (m === "import") return t("onboarding.importSecretTitle");
    if (m === "watch") return t("onboarding.watchOnly");
    return t("home.addWallet");
  };

  const body = () => (
    <View style={{ gap: 18 }}>
      <QrScannerSheet
        sensitive
        allowSensitiveGallery={true}
        open={importScan() !== null && importScan() === method()}
        onClose={() => importScan.set(null)}
        onDecoded={acceptImportScan}
      />
      <If
        when={method() === null}
        else={
          <View style={{ gap: 14 }}>
            <If when={method() === "create"}>
              <FresnicaCard gap={14}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                    <SettingsIconTile name="plus" />
                    <SectionTitle
                      title={t("onboarding.create")}
                      subtitle={t("onboarding.createSubtitle")}
                    />
                  </View>
                  <If when={showNetworkBadge()}>
                    <StatusPill
                      label={networkBadgeLabel()}
                      tone={network() === "mainnet" ? "warning" : "primary"}
                    />
                  </If>
                </View>
                <FieldInput
                  label={t("onboarding.walletName")}
                  placeholder={t("onboarding.mainWalletPlaceholder")}
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <AppPassphraseFields fields={protection} existing={requiresExistingAppPassphrase()} />
                <SecurityNote
                  icon="shieldCheck"
                  text={t("onboarding.createNotice")}
                />
                <SegmentedControl<NewMnemonicWordCount>
                  accessibilityLabel={t("accounts.add.create.recoveryPhraseLength")}
                  options={[
                    { id: "24", label: t("accounts.add.create.words24") },
                    { id: "12", label: t("accounts.add.create.words12") },
                  ]}
                  selected={mnemonicWordCount()}
                  onSelect={(count) => mnemonicWordCount.set(count)}
                />
                <FresnicaButton
                  label={t("accounts.add.create.generateAction")}
                  icon="plus"
                  disabled={!protection.ready(requiresExistingAppPassphrase())}
                  onPress={() => {
                    if (busy()) return;
                    busy.set(true);
                    void prepareGeneratedMnemonicDraftsAsync(labelInput(), passcodeInput(), mnemonicWordCount(), protection.confirmation(), protection.shortRiskAccepted())
                      .then((id) => {
                        ownedSessionId.set(id);
                        if (id) protection.reset();
                      })
                      .finally(() => busy.set(false));
                  }}
                />
              </FresnicaCard>
            </If>

            <If when={method() === "derive"}>
              <FresnicaCard gap={14}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                  <SettingsIconTile name="gitFork" />
                  <SectionTitle
                    title={t("onboarding.deriveExisting")}
                    subtitle={t("onboarding.deriveExistingDesc")}
                  />
                </View>
                <FieldInput
                  label={t("onboarding.walletName")}
                  placeholder={t("onboarding.mainWalletPlaceholder")}
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                    {t("accounts.add.deriveHd.source")}
                  </Text>
                  <If
                    when={listHdSourceCandidates().length > 0}
                    else={<Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("accounts.add.deriveHd.unavailableSubtitle")}</Text>}
                  >
                    <GroupedCard>
                      <Each of={listHdSourceCandidates()} key={(c) => c.signerId}>
                        {(c) => (
                          <ListRow
                            title={c().accountLabel}
                            subtitle={c().signerPublicKey.slice(0, 8) + "…" + c().signerPublicKey.slice(-6)}
                            selected={hdSourceSignerId() === c().signerId}
                            onPress={() => hdSourceSignerId.set(c().signerId)}
                          />
                        )}
                      </Each>
                    </GroupedCard>
                  </If>
                </View>
                <FieldInput
                  label={t("account.derivationIndex")}
                  placeholder="0"
                  value={hdIndexInput()}
                  onChange={(v) => hdIndexInput.set(v)}
                />
                <If
                  when={parseAccountImportIndex(hdIndexInput()) !== undefined}
                  else={<Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{t("accounts.add.deriveHd.invalidIndex")}</Text>}
                >
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {`${t("accounts.add.deriveHd.path")}: ${stellarHdPath(parseAccountImportIndex(hdIndexInput()) ?? 0)}`}
                  </Text>
                </If>
                <AppPassphraseFields fields={protection} existing={requiresExistingAppPassphrase()} />
                <FresnicaButton
                  label={t("onboarding.deriveExisting")}
                  icon="gitFork"
                  disabled={!listHdSourceCandidates().some((c) => c.signerId === hdSourceSignerId()) || parseAccountImportIndex(hdIndexInput()) === undefined}
                  onPress={() => {
                    const idx = parseAccountImportIndex(hdIndexInput());
                    const candidates = listHdSourceCandidates();
                    const pickedId = hdSourceSignerId();
                    const picked = candidates.find((c) => c.signerId === pickedId);
                    const pickedWallet = picked
                      ? wallets().find((w) => w.network === network() && nshAccountId(w) === picked.signerId && w.protected && !w.hidden)
                      : undefined;
                    if (idx === undefined || !picked || !pickedWallet) return;
                    if (busy()) return;
                    busy.set(true);
                    void deriveExistingWalletAsync({
                      sourceSignerId: picked.signerId,
                      index: idx,
                      appPassphrase: passcodeInput(),
                      label: labelInput().trim() || undefined,
                    })
                      .then((ok) => { if (ok) finish(); })
                      .finally(() => busy.set(false));
                  }}
                />
              </FresnicaCard>
            </If>

            <If when={method() === "phrase"}>
              <FresnicaCard gap={14}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                    <SettingsIconTile name="keyRound" />
                    <SectionTitle
                      title={t("onboarding.importPhraseTitle")}
                      subtitle={t("onboarding.importPhraseSubtitle")}
                    />
                  </View>
                  <If when={showNetworkBadge()}>
                    <StatusPill
                      label={networkBadgeLabel()}
                      tone={network() === "mainnet" ? "warning" : "primary"}
                    />
                  </If>
                </View>
                <FieldInput
                  label={t("onboarding.walletName")}
                  placeholder={t("onboarding.restoredWalletPlaceholder")}
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label={t("onboarding.phraseLabel")}
                  placeholder={t("onboarding.phrasePlaceholder")}
                  value={phraseInput()}
                  masked={true}
                  onChange={(v) => { phraseInput.set(v); invalidScan.set(null); }}
                  labelAction={scanAction("phrase")}
                />
                <If when={invalidScan() === "phrase" || (phraseInput().trim().length > 0 && checkMnemonicWordFormat(phraseInput()) === "invalid")}>
                  <Text style={{ color: appTheme().colors.negative }}>{t("accounts.add.import.invalidMnemonicFormat")}</Text>
                </If>
                <FieldInput
                  label={t("accounts.add.import.mnemonicPassphrase")}
                  placeholder={t("accounts.add.import.mnemonicPassphrasePlaceholder")}
                  value={mnemonicPassphraseInput()}
                  masked={true}
                  onChange={(v) => mnemonicPassphraseInput.set(v)}
                />
                <FieldInput
                  label={t("accounts.add.import.mnemonicIndex")}
                  placeholder="0"
                  value={mnemonicIndexInput()}
                  onChange={(v) => mnemonicIndexInput.set(v)}
                />
                <If when={parseAccountImportIndex(mnemonicIndexInput()) === undefined}>
                  <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{t("accounts.add.import.invalidIndex")}</Text>
                </If>
                <FieldInput
                  label={t("accounts.add.import.mnemonicLanguage")}
                  placeholder={t("accounts.add.import.mnemonicLanguagePlaceholder")}
                  value={mnemonicLanguageInput()}
                  onChange={(v) => mnemonicLanguageInput.set(v)}
                />
                <AppPassphraseFields fields={protection} existing={requiresExistingAppPassphrase()} />
                <SecurityNote
                  icon="lockKeyhole"
                  text={t("onboarding.phraseNotice")}
                />
                <FresnicaButton
                  label={t("onboarding.importPhraseBtn")}
                  icon="keyRound"
                  disabled={
                    !protection.ready(requiresExistingAppPassphrase()) ||
                    checkMnemonicWordFormat(phraseInput()) !== "valid" ||
                    parseAccountImportIndex(mnemonicIndexInput()) === undefined ||
                    !isSupportedMnemonicImportLanguage(mnemonicLanguageInput())
                  }
                  onPress={() => {
                    const idx = parseAccountImportIndex(mnemonicIndexInput());
                    if (idx === undefined) return;
                    if (busy()) return;
                    busy.set(true);
                    void importExistingWalletAsync({
                      kind: "mnemonic",
                      mnemonic: phraseInput(),
                      mnemonicPassphrase: mnemonicPassphraseInput(),
                      index: idx,
                      language: mnemonicLanguageInput().trim() || undefined,
                      appPassphrase: passcodeInput(),
                      confirmAppPassphrase: protection.confirmation(),
                      shortPassphraseRiskAccepted: protection.shortRiskAccepted(),
                      label: labelInput().trim() || undefined,
                    })
                      .then((ok) => { if (ok) finish(); })
                      .finally(() => busy.set(false));
                  }}
                />
              </FresnicaCard>
            </If>

            <If when={method() === "import"}>
              <FresnicaCard gap={14}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                    <SettingsIconTile name="lockKeyhole" />
                    <SectionTitle
                      title={t("onboarding.importSecretTitle")}
                      subtitle={t("onboarding.importSecretSubtitle")}
                    />
                  </View>
                  <If when={showNetworkBadge()}>
                    <StatusPill
                      label={networkBadgeLabel()}
                      tone={network() === "mainnet" ? "warning" : "primary"}
                    />
                  </If>
                </View>
                <FieldInput
                  label={t("onboarding.walletName")}
                  placeholder={t("onboarding.importedWalletPlaceholder")}
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label={t("account.secretKeyPlaceholder")}
                  placeholder="S..."
                  value={secretInput()}
                  masked={true}
                  onChange={(v) => { secretInput.set(v); invalidScan.set(null); }}
                  labelAction={scanAction("import")}
                />
                <If when={invalidScan() === "import"}>
                  <Text style={{ color: appTheme().colors.negative }}>{t("accounts.add.import.invalidSecretFormat")}</Text>
                </If>
                <AppPassphraseFields fields={protection} existing={requiresExistingAppPassphrase()} />
                <SecurityNote
                  icon="shieldCheck"
                  text={t("onboarding.secretNotice")}
                />
                <FresnicaButton
                  label={t("onboarding.importSecretTitle")}
                  icon="lockKeyhole"
                  disabled={!protection.ready(requiresExistingAppPassphrase())}
                  onPress={() => {
                    if (busy()) return;
                    busy.set(true);
                    void importExistingWalletAsync({
                      kind: "secret",
                      secret: secretInput(),
                      appPassphrase: passcodeInput(),
                      confirmAppPassphrase: protection.confirmation(),
                      shortPassphraseRiskAccepted: protection.shortRiskAccepted(),
                      label: labelInput().trim() || undefined,
                    })
                      .then((ok) => { if (ok) finish(); })
                      .finally(() => busy.set(false));
                  }}
                />
              </FresnicaCard>
            </If>

            <If when={method() === "watch"}>
              <FresnicaCard gap={14}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                    <SettingsIconTile name="eye" />
                    <SectionTitle
                      title={t("onboarding.watchOnly")}
                      subtitle={t("onboarding.watchSubtitle")}
                    />
                  </View>
                  <StatusPill label={t("onboarding.readOnlyPill")} tone="neutral" />
                </View>
                <FieldInput
                  label={t("onboarding.accountLabel")}
                  placeholder={t("onboarding.watchAccountPlaceholder")}
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label={t("onboarding.publicAddressLabel")}
                  placeholder="G..."
                  value={addressInput()}
                  onChange={(v) => addressInput.set(v)}
                />
                <SecurityNote
                  icon="eye"
                  text={t("onboarding.watchNotice")}
                />
                <FresnicaButton
                  label={t("onboarding.addWatchBtn")}
                  icon="eye"
                  onPress={() => {
                    if (busy()) return;
                    busy.set(true);
                    void registerWatchOnlyAccountAsync(addressInput(), labelInput())
                      .then((ok) => { if (ok) finish(); })
                      .finally(() => busy.set(false));
                  }}
                />
              </FresnicaCard>
            </If>

            <If when={props.embedded}>
              <FresnicaButton
                label={t("common.back")}
                variant="secondary"
                icon="arrowLeft"
                onPress={() => method.set(null)}
              />
            </If>
          </View>
        }
      >
        <View style={{ gap: 20 }}>
          <If when={props.embedded}>
            <View style={{ alignItems: "center", paddingTop: 24, paddingBottom: 4, gap: 12 }}>
              <AppBrandMark size={52} label="Fresnica" />
              <Text
                style={{
                  fontSize: 15,
                  lineHeight: 22,
                  color: appTheme().colors.textSecondary,
                  textAlign: "center",
                  paddingHorizontal: 12,
                }}
              >
                {t("onboarding.subtitle")}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                <If when={showNetworkBadge()}>
                  <StatusPill
                    label={networkBadgeLabel()}
                    tone={network() === "mainnet" ? "warning" : "primary"}
                  />
                </If>
                <StatusPill label={t("onboarding.pillSelfCustody")} tone="neutral" />
                <StatusPill label={t("onboarding.pillLocalEnc")} tone="neutral" />
              </View>
            </View>
          </If>

          <View style={{ gap: 8 }}>
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: appTheme().colors.textTertiary,
                paddingHorizontal: 4,
              }}
            >
              {t("onboarding.chooseMethod")}
            </Text>
            <GroupedCard>
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="plus" />}
                title={t("onboarding.create")}
                subtitle={t("onboarding.cardCreateSub")}
                navigation={true}
                onPress={() => method.set("create")}
              />
              <If when={wallets().some((w) => w.protected)}>
                <ListRow
                  appearance="settings"
                  leading={<SettingsIconTile name="gitFork" />}
                  title={t("onboarding.deriveExisting")}
                  subtitle={t("onboarding.deriveExistingDesc")}
                  navigation={true}
                  onPress={() => method.set("derive")}
                />
              </If>
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="keyRound" />}
                title={t("onboarding.importPhraseTitle")}
                subtitle={t("onboarding.cardPhraseSub")}
                navigation={true}
                onPress={() => method.set("phrase")}
              />
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="lockKeyhole" />}
                title={t("onboarding.importSecretTitle")}
                subtitle={t("onboarding.cardSecretSub")}
                navigation={true}
                onPress={() => method.set("import")}
              />
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="eye" />}
                title={t("onboarding.watchOnly")}
                subtitle={t("onboarding.cardWatchSub")}
                navigation={true}
                last={true}
                onPress={() => method.set("watch")}
              />
            </GroupedCard>
          </View>
        </View>
      </If>
    </View>
  );

  const draftSheet = () => (
    <BottomSheet
      sensitive={true}
      open={activeSessionId() !== null}
      title={t("accounts.add.backup.title")}
      onClose={discard}
    >
      <If when={activeSessionId()}>
        {(sessionId) => <GeneratedWalletBackup sessionId={sessionId()} onSaved={finish} />}
      </If>
    </BottomSheet>
  );

  if (props.embedded) {
    return <View>{body()}{draftSheet()}</View>;
  }

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={methodTitle()}
        subtitle={method() === null && showNetworkBadge() ? networkBadgeLabel() : undefined}
        onBack={() => {
          if (method() !== null) {
            discard();
            method.set(null);
          } else {
            props.onBack?.();
          }
        }}
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28 }}>{body()}</View>
      </Scroll>
      {draftSheet()}
    </View>
  );
}
