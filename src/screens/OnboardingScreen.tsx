import { Text, View, signal } from "nsh";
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
  ListRow,
  SectionTitle,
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

  const handleAddWatch = () => {
    if (addWatchOnlyWallet(addressInput(), labelInput())) finish();
  };

  const handleCreate = () => {
    if (createProtectedWallet(labelInput(), passcodeInput())) finish();
  };

  const handleImportPhrase = () => {
    if (importMnemonicWallet(labelInput(), phraseInput(), passcodeInput())) finish();
  };

  const handleImportSecret = () => {
    if (importSecretWallet(labelInput(), secretInput(), passcodeInput())) finish();
  };

  return (
    <View style={{ gap: 14 }}>
      <If when={!props.embedded && props.onBack}>
        <SubpageHeader
          title={method() === null ? "Add Account" : "Set up Wallet"}
          onBack={() => {
            if (method() !== null) {
              method.set(null);
            } else {
              props.onBack?.();
            }
          }}
        />
      </If>

      <If
        when={method() === null}
        else={
          <FresnicaCard gap={10}>
            <If when={method() === "create"}>
              <View style={{ gap: 10 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title="Create new wallet"
                  subtitle="Generate a 12-word recovery phrase encrypted with your passcode."
                />
                <FieldInput label="Wallet name" placeholder="Main Wallet" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Passcode" placeholder="Enter wallet passcode" value={passcodeInput()} masked={true} onChange={(v) => passcodeInput.set(v)} />
                <FresnicaButton label="Generate 12-word wallet" onPress={handleCreate} />
              </View>
            </If>

            <If when={method() === "phrase"}>
              <View style={{ gap: 10 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title="Import recovery phrase"
                  subtitle="Restore an existing 12 or 24-word BIP-39 Stellar phrase."
                />
                <FieldInput label="Wallet name" placeholder="Restored Wallet" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Recovery phrase (12 or 24 words)" placeholder="word1 word2 ..." value={phraseInput()} masked={true} onChange={(v) => phraseInput.set(v)} />
                <FieldInput label="Passcode" placeholder="Protect imported wallet" value={passcodeInput()} masked={true} onChange={(v) => passcodeInput.set(v)} />
                <FresnicaButton label="Import recovery phrase" onPress={handleImportPhrase} />
              </View>
            </If>

            <If when={method() === "import"}>
              <View style={{ gap: 10 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title="Import secret key"
                  subtitle="Restore from a Stellar Ed25519 secret seed (S...)."
                />
                <FieldInput label="Wallet name" placeholder="Imported Key" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Stellar secret key" placeholder="S..." value={secretInput()} masked={true} onChange={(v) => secretInput.set(v)} />
                <FieldInput label="Passcode" placeholder="Protect imported wallet" value={passcodeInput()} masked={true} onChange={(v) => passcodeInput.set(v)} />
                <FresnicaButton label="Import secret key" onPress={handleImportSecret} />
              </View>
            </If>

            <If when={method() === "watch"}>
              <View style={{ gap: 10 }}>
                <SectionTitle
                  eyebrow={network().toUpperCase()}
                  title="Add watch-only account"
                  subtitle="Track balances and activity with a public G... address."
                />
                <FieldInput label="Wallet name" placeholder="Treasury Watch" value={labelInput()} onChange={(v) => labelInput.set(v)} />
                <FieldInput label="Public Stellar address" placeholder="G..." value={addressInput()} onChange={(v) => addressInput.set(v)} />
                <FresnicaButton label="Add watch account" onPress={handleAddWatch} />
              </View>
            </If>

            <If when={Boolean(props.embedded)}>
              <FresnicaButton
                label="Choose another method"
                variant="ghost"
                compact={true}
                onPress={() => method.set(null)}
              />
            </If>
          </FresnicaCard>
        }
      >
        <View style={{ gap: 14 }}>
          <If when={Boolean(props.embedded)}>
            <FresnicaCard gap={8}>
              <AppBrandMark label="Fresnica" />
              <Text style={{ ...appTheme().typography.title, color: appTheme().colors.textPrimary }}>
                Welcome to Fresnica
              </Text>
              <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                Self-custodial Stellar wallet powered by pure Rust fresnica-client on {network().toUpperCase()}.
              </Text>
            </FresnicaCard>
          </If>

          <FresnicaCard gap={2}>
            <ListRow
              title="Create new wallet"
              subtitle="Generate a 12-word Stellar recovery phrase"
              chevron={true}
              onPress={() => method.set("create")}
            />
            <ListRow
              title="Import recovery phrase"
              subtitle="Restore from a 12 or 24-word BIP-39 phrase"
              chevron={true}
              onPress={() => method.set("phrase")}
            />
            <ListRow
              title="Import secret key"
              subtitle="Restore from a Stellar S... secret seed"
              chevron={true}
              onPress={() => method.set("import")}
            />
            <ListRow
              title="Add watch-only account"
              subtitle="Track any G... address without private keys"
              chevron={true}
              onPress={() => method.set("watch")}
            />
          </FresnicaCard>
        </View>
      </If>
    </View>
  );
}
