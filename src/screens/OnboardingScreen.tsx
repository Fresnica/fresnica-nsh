import { Scroll, Text, View, signal } from "nsh";
import { t } from "../i18n";
import {
  addWatchOnlyWallet,
  appTheme,
  createProtectedWallet,
  importMnemonicWallet,
  importSecretWallet,
  network,
} from "../state/wallet";
import {
  AppBrandMark,
  AppIcon,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  ListRow,
  SectionTitle,
  SettingsIconTile,
  StatusPill,
  SubpageHeader,
  type AppIconName,
} from "../ui/components";

type AddMethod = "create" | "phrase" | "import" | "watch" | null;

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
  const method = signal<AddMethod>(null);
  const labelInput = signal("");
  const addressInput = signal("");
  const phraseInput = signal("");
  const secretInput = signal("");
  const passcodeInput = signal("");

  const resetInputs = () => {
    labelInput.set("");
    addressInput.set("");
    phraseInput.set("");
    secretInput.set("");
    passcodeInput.set("");
  };

  const finish = () => {
    resetInputs();
    method.set(null);
    props.onDone?.();
  };

  const methodTitle = () => {
    const m = method();
    if (m === "create") return t("onboarding.create");
    if (m === "phrase") return "Import recovery phrase";
    if (m === "import") return "Import secret key";
    if (m === "watch") return t("onboarding.watchOnly");
    return t("home.addWallet");
  };

  const body = () => (
    <View style={{ gap: 18 }}>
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
                      subtitle="Generate a 12-word recovery phrase encrypted with your passcode."
                    />
                  </View>
                  <StatusPill
                    label={network().toUpperCase()}
                    tone={network() === "mainnet" ? "warning" : "primary"}
                  />
                </View>
                <FieldInput
                  label="Wallet name"
                  placeholder="Main Wallet"
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label="Passcode"
                  placeholder="Enter wallet passcode"
                  value={passcodeInput()}
                  masked={true}
                  onChange={(v) => passcodeInput.set(v)}
                />
                <SecurityNote
                  icon="shieldCheck"
                  text="Keys are generated offline and encrypted locally on this device. You can verify or defer backup right after creation."
                />
                <FresnicaButton
                  label="Generate 12-word wallet"
                  icon="plus"
                  onPress={() => {
                    if (createProtectedWallet(labelInput(), passcodeInput())) finish();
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
                      title="Import recovery phrase"
                      subtitle="Restore an existing 12 or 24-word Stellar phrase."
                    />
                  </View>
                  <StatusPill
                    label={network().toUpperCase()}
                    tone={network() === "mainnet" ? "warning" : "primary"}
                  />
                </View>
                <FieldInput
                  label="Wallet name"
                  placeholder="Restored Wallet"
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label="Recovery phrase (12 or 24 words)"
                  placeholder="word1 word2 ..."
                  value={phraseInput()}
                  masked={true}
                  onChange={(v) => phraseInput.set(v)}
                />
                <FieldInput
                  label="Passcode"
                  placeholder="Choose a passcode"
                  value={passcodeInput()}
                  masked={true}
                  onChange={(v) => passcodeInput.set(v)}
                />
                <SecurityNote
                  icon="lockKeyhole"
                  text="Separate words with single spaces. Standard BIP-39 Stellar derivation (m/44'/148'/0') is used."
                />
                <FresnicaButton
                  label="Import phrase"
                  icon="keyRound"
                  onPress={() => {
                    if (importMnemonicWallet(labelInput(), phraseInput(), passcodeInput())) finish();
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
                      title="Import secret key"
                      subtitle="Import an existing Stellar S... secret key protected with your passcode."
                    />
                  </View>
                  <StatusPill
                    label={network().toUpperCase()}
                    tone={network() === "mainnet" ? "warning" : "primary"}
                  />
                </View>
                <FieldInput
                  label="Wallet name"
                  placeholder="Imported Wallet"
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label="Secret key (S...)"
                  placeholder="S..."
                  value={secretInput()}
                  masked={true}
                  onChange={(v) => secretInput.set(v)}
                />
                <FieldInput
                  label="Passcode"
                  placeholder="Choose a passcode"
                  value={passcodeInput()}
                  masked={true}
                  onChange={(v) => passcodeInput.set(v)}
                />
                <SecurityNote
                  icon="shieldCheck"
                  text="Your secret key never leaves this device and is encrypted with your wallet passcode."
                />
                <FresnicaButton
                  label="Import secret key"
                  icon="lockKeyhole"
                  onPress={() => {
                    if (importSecretWallet(labelInput(), secretInput(), passcodeInput())) finish();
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
                      subtitle="Track any public G... Stellar address without storing a secret key."
                    />
                  </View>
                  <StatusPill label="READ-ONLY" tone="neutral" />
                </View>
                <FieldInput
                  label="Account label"
                  placeholder="Watch Account"
                  value={labelInput()}
                  onChange={(v) => labelInput.set(v)}
                />
                <FieldInput
                  label="Public address (G...)"
                  placeholder="G..."
                  value={addressInput()}
                  onChange={(v) => addressInput.set(v)}
                />
                <SecurityNote
                  icon="eye"
                  text="Watch-only accounts can inspect balances and activity, and can be upgraded with a signer later."
                />
                <FresnicaButton
                  label="Add watch-only account"
                  icon="eye"
                  onPress={() => {
                    if (addWatchOnlyWallet(addressInput(), labelInput())) finish();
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
                <StatusPill
                  label={network().toUpperCase()}
                  tone={network() === "mainnet" ? "warning" : "primary"}
                />
                <StatusPill label="Self-custody" tone="neutral" />
                <StatusPill label="Local encryption" tone="neutral" />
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
              CHOOSE SETUP METHOD
            </Text>
            <GroupedCard>
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="plus" />}
                title={t("onboarding.create")}
                subtitle="Generate a 12-word recovery phrase"
                navigation={true}
                onPress={() => method.set("create")}
              />
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="keyRound" />}
                title="Import recovery phrase"
                subtitle="Restore using 12 or 24 words"
                navigation={true}
                onPress={() => method.set("phrase")}
              />
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="lockKeyhole" />}
                title="Import secret key"
                subtitle="Import a Stellar S... secret key"
                navigation={true}
                onPress={() => method.set("import")}
              />
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="eye" />}
                title={t("onboarding.watchOnly")}
                subtitle="Track a public G... address (read-only)"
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

  if (props.embedded) {
    return body();
  }

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={methodTitle()}
        subtitle={method() === null ? network().toUpperCase() : undefined}
        onBack={() => {
          if (method() !== null) {
            method.set(null);
          } else {
            props.onBack?.();
          }
        }}
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28 }}>{body()}</View>
      </Scroll>
    </View>
  );
}
