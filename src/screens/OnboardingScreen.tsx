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
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  ListRow,
  SectionTitle,
  SettingsIconTile,
  SubpageHeader,
} from "../ui/components";

type AddMethod = "create" | "phrase" | "import" | "watch" | null;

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

  const body = () => (
    <View style={{ gap: 18 }}>
      <If
        when={method() === null}
        else={
          <FresnicaCard gap={12}>
            <If when={method() === "create"}>
              <View style={{ gap: 12 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title={t("onboarding.create")}
                  subtitle="Generate a 12-word recovery phrase encrypted with your passcode."
                />
                <FieldInput label="Wallet name" placeholder="Main Wallet" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Passcode" placeholder="Enter wallet passcode" value={passcodeInput()} masked={true} onChange={(v) => passcodeInput.set(v)} />
                <FresnicaButton label="Generate 12-word wallet" onPress={() => { if (createProtectedWallet(labelInput(), passcodeInput())) finish(); }} />
              </View>
            </If>

            <If when={method() === "phrase"}>
              <View style={{ gap: 12 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title="Import recovery phrase"
                  subtitle="Restore an existing 12 or 24-word Stellar phrase."
                />
                <FieldInput label="Wallet name" placeholder="Restored Wallet" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Recovery phrase (12 or 24 words)" placeholder="word1 word2 ..." value={phraseInput()} masked={true} onChange={(v) => phraseInput.set(v)} />
                <FieldInput label="Passcode" placeholder="Choose a passcode" value={passcodeInput()} masked={true} onChange={(v) => passcodeInput.set(v)} />
                <FresnicaButton label="Import phrase" onPress={() => { if (importMnemonicWallet(labelInput(), phraseInput(), passcodeInput())) finish(); }} />
              </View>
            </If>

            <If when={method() === "import"}>
              <View style={{ gap: 12 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title="Import secret key"
                  subtitle="Import an existing Stellar S... secret key protected with your passcode."
                />
                <FieldInput label="Wallet name" placeholder="Imported Wallet" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Secret key (S...)" placeholder="S..." value={secretInput()} masked={true} onChange={(v) => secretInput.set(v)} />
                <FieldInput label="Passcode" placeholder="Choose a passcode" value={passcodeInput()} masked={true} onChange={(v) => passcodeInput.set(v)} />
                <FresnicaButton label="Import secret key" onPress={() => { if (importSecretWallet(labelInput(), secretInput(), passcodeInput())) finish(); }} />
              </View>
            </If>

            <If when={method() === "watch"}>
              <View style={{ gap: 12 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title={t("onboarding.watchOnly")}
                  subtitle="Track any public G... Stellar address without storing a secret key."
                />
                <FieldInput label="Account label" placeholder="Watch Account" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Public address (G...)" placeholder="G..." value={addressInput()} onChange={(v) => addressInput.set(v)} />
                <FresnicaButton label="Add watch-only account" onPress={() => { if (addWatchOnlyWallet(addressInput(), labelInput())) finish(); }} />
              </View>
            </If>

            <If when={props.embedded}>
              <FresnicaButton label={t("common.back")} variant="secondary" onPress={() => method.set(null)} />
            </If>
          </FresnicaCard>
        }
      >
        <View style={{ gap: 20 }}>
          <If when={props.embedded}>
            <View style={{ alignItems: "center", paddingTop: 28, paddingBottom: 8, gap: 10 }}>
              <AppBrandMark size={48} label="Fresnica" />
              <Text
                style={{
                  fontSize: 15,
                  lineHeight: 21,
                  color: appTheme().colors.textSecondary,
                  textAlign: "center",
                }}
              >
                {t("onboarding.subtitle")}
              </Text>
            </View>
          </If>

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
      </If>
    </View>
  );

  if (props.embedded) {
    return body();
  }

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={method() === null ? t("home.addWallet") : "Set up Wallet"}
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
