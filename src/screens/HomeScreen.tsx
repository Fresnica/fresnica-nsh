import { Clipboard, Text, View, signal } from "nsh";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import {
  addWatchOnlyWallet,
  balanceSnapshot,
  createProtectedWallet,
  discreetMode,
  fundSelectedTestnetAccount,
  importSecretWallet,
  lastCreatedMnemonic,
  network,
  palette,
  receiveMode,
  refreshHorizon,
  removeSelectedWallet,
  selectWallet,
  selectedWallet,
  sendMode,
  shortAddress,
  statusBanner,
  wallets,
} from "../state/wallet";

type AddMode = "watch" | "create" | "import";

export function HomeScreen() {
  const addMode = signal<AddMode>("watch");
  const labelInput = signal("");
  const addressInput = signal("");
  const secretInput = signal("");
  const passcodeInput = signal("");

  const handleAddWatch = () => {
    if (addWatchOnlyWallet(addressInput(), labelInput())) {
      addressInput.set("");
      labelInput.set("");
    }
  };

  const handleCreateWallet = () => {
    if (createProtectedWallet(labelInput(), passcodeInput())) {
      labelInput.set("");
      passcodeInput.set("");
    }
  };

  const handleImportSecret = () => {
    if (importSecretWallet(labelInput(), secretInput(), passcodeInput())) {
      labelInput.set("");
      secretInput.set("");
      passcodeInput.set("");
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <If when={lastCreatedMnemonic()}>
        {(backup) => (
          <Card gap={8}>
            <SectionTitle
              title="Backup recovery phrase"
              subtitle={`${backup().name} · ${shortAddress(backup().address)}`}
            />
            <Text style={{ fontSize: 13, color: palette().accentOrange, fontWeight: "600" }}>
              {backup().phrase}
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <SecondaryButton
                label="Copy phrase"
                onPress={() => {
                  void Clipboard.writeText(backup().phrase);
                  statusBanner.set("Copied recovery phrase");
                }}
              />
              <SecondaryButton
                label="Dismiss backup"
                onPress={() => lastCreatedMnemonic.set(null)}
              />
            </View>
          </Card>
        )}
      </If>

      <If
        when={selectedWallet()}
        else={
          <Card>
            <SectionTitle
              title={`No ${network()} wallet yet`}
              subtitle="Add a watch-only Stellar address or create/import a protected wallet below."
            />
          </Card>
        }
      >
        {(w) => (
          <Card gap={10}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 16, fontWeight: "700", color: palette().contentPrimary }}>
                  {w().name}
                </Text>
                <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                  {`${shortAddress(w().address)} · ${w().protected ? "Protected signer" : "Watch-only"}`}
                </Text>
              </View>
              <SecondaryButton
                label="Copy address"
                onPress={() => {
                  void Clipboard.writeText(w().address);
                  statusBanner.set(`Copied ${shortAddress(w().address)}`);
                }}
              />
            </View>

            <View
              style={{
                backgroundColor: palette().background,
                borderRadius: 10,
                padding: 12,
                gap: 4,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                Native XLM balance
              </Text>
              <Text style={{ fontSize: 24, fontWeight: "700", color: palette().contentPrimary }}>
                {discreetMode()
                  ? "•••• XLM"
                  : balanceSnapshot()
                    ? `${balanceSnapshot()!.xlmBalance} XLM`
                    : "Not loaded"}
              </Text>
              <If when={balanceSnapshot()}>
                {(snap) => (
                  <Text style={{ fontSize: 11, color: palette().contentMuted }}>
                    {snap().exists
                      ? `Seq: ${snap().sequence} · Subentries: ${snap().subentryCount}${snap().fromCache ? " · cached" : ""}`
                      : "Account unfunded on ledger"}
                  </Text>
                )}
              </If>
            </View>

            <If when={(balanceSnapshot()?.assets.filter((a) => a.identity !== "XLM").length ?? 0) > 0}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: "600", color: palette().contentSecondary }}>
                  Issued Assets
                </Text>
                <Each
                  of={balanceSnapshot()!.assets.filter((a) => a.identity !== "XLM")}
                  key={(a) => a.identity}
                >
                  {(asset) => (
                    <Text style={{ fontSize: 12, color: palette().contentPrimary }}>
                      {discreetMode() ? `${asset().identity}: ••••` : `${asset().identity}: ${asset().balance}`}
                    </Text>
                  )}
                </Each>
              </View>
            </If>

            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <PrimaryButton label="Refresh" onPress={() => void refreshHorizon()} />
              <PrimaryButton label="Send / Trade" onPress={() => sendMode.set(true)} />
              <SecondaryButton label="Receive QR" onPress={() => receiveMode.set(true)} />
              <If when={network() === "testnet"}>
                <SecondaryButton
                  label="Fund via Friendbot"
                  onPress={() => void fundSelectedTestnetAccount()}
                />
              </If>
              <SecondaryButton
                label="Remove wallet"
                danger={true}
                onPress={removeSelectedWallet}
              />
            </View>
          </Card>
        )}
      </If>

      <If when={wallets().length > 1}>
        <Card gap={8}>
          <SectionTitle title="Wallets" />
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Each of={wallets()} key={(w) => w.name}>
              {(item) => (
                <SecondaryButton
                  label={`${item().name} (${shortAddress(item().address)})`}
                  onPress={() => selectWallet(item().name)}
                />
              )}
            </Each>
          </View>
        </Card>
      </If>

      <Card gap={10}>
        <SectionTitle
          title="Add wallet or watch account"
          subtitle="Stored in fresnica-client WalletStorage (zero plaintext secrets)"
        />
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <SecondaryButton
            label={addMode() === "watch" ? "Watch-only ✓" : "Watch-only"}
            onPress={() => addMode.set("watch")}
          />
          <SecondaryButton
            label={addMode() === "create" ? "Create new ✓" : "Create new"}
            onPress={() => addMode.set("create")}
          />
          <SecondaryButton
            label={addMode() === "import" ? "Import secret ✓" : "Import secret"}
            onPress={() => addMode.set("import")}
          />
        </View>

        <FieldInput
          label="Wallet name"
          placeholder="Primary"
          value={labelInput()}
          onChange={(v) => labelInput.set(v)}
        />

        <If when={addMode() === "watch"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Public Stellar address"
              placeholder="G..."
              value={addressInput()}
              onChange={(v) => addressInput.set(v)}
            />
            <PrimaryButton label="Add watch account" onPress={handleAddWatch} />
          </View>
        </If>

        <If when={addMode() === "create"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Passcode"
              placeholder="At least 4 characters"
              value={passcodeInput()}
              masked={true}
              onChange={(v) => passcodeInput.set(v)}
            />
            <PrimaryButton label="Generate 12-word wallet" onPress={handleCreateWallet} />
          </View>
        </If>

        <If when={addMode() === "import"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Secret key (S...)"
              placeholder="S..."
              value={secretInput()}
              masked={true}
              onChange={(v) => secretInput.set(v)}
            />
            <FieldInput
              label="Passcode"
              placeholder="Protect imported key"
              value={passcodeInput()}
              masked={true}
              onChange={(v) => passcodeInput.set(v)}
            />
            <PrimaryButton label="Import secret key" onPress={handleImportSecret} />
          </View>
        </If>
      </Card>
    </View>
  );
}
