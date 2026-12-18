import { Clipboard, Text, View, signal } from "nsh";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import {
  accounts,
  addWatchOnlyAccount,
  createProtectedAccount,
  deleteSelectedAccount,
  discreetMode,
  fundSelectedTestnetAccount,
  importSecretAccount,
  lastCreatedMnemonic,
  network,
  palette,
  receiveMode,
  refreshHorizon,
  selectAccount,
  selectedAccount,
  sendMode,
  shortAddress,
  snapshot,
  statusBanner,
} from "../state/wallet";

type AddMode = "watch" | "create" | "import";

export function HomeScreen() {
  const addMode = signal<AddMode>("watch");
  const labelInput = signal("");
  const addressInput = signal("");
  const secretInput = signal("");
  const passcodeInput = signal("");

  const handleAddWatch = () => {
    if (addWatchOnlyAccount(addressInput(), labelInput())) {
      addressInput.set("");
      labelInput.set("");
    }
  };

  const handleCreateWallet = () => {
    if (createProtectedAccount(labelInput(), passcodeInput())) {
      labelInput.set("");
      passcodeInput.set("");
    }
  };

  const handleImportSecret = () => {
    if (importSecretAccount(labelInput(), secretInput(), passcodeInput())) {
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
              subtitle={`Generated for ${shortAddress(backup().address)}`}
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
        when={selectedAccount()}
        else={
          <Card>
            <SectionTitle
              title={`No ${network()} account yet`}
              subtitle="Add a watch-only Stellar address or create/import a protected wallet below."
            />
          </Card>
        }
      >
        {(acct) => (
          <Card gap={10}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 16, fontWeight: "700", color: palette().contentPrimary }}>
                  {acct().label}
                </Text>
                <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                  {`${shortAddress(acct().address)} · ${acct().protected ? "Protected signer" : "Watch-only"}`}
                </Text>
              </View>
              <SecondaryButton
                label="Copy address"
                onPress={() => {
                  void Clipboard.writeText(acct().address);
                  statusBanner.set(`Copied ${shortAddress(acct().address)}`);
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
                  : snapshot()
                    ? `${snapshot()!.xlmBalance} XLM`
                    : "Not loaded"}
              </Text>
              <If when={snapshot()}>
                {(snap) => (
                  <Text style={{ fontSize: 11, color: palette().contentMuted }}>
                    {snap().exists
                      ? `Seq: ${snap().sequence} · Subentries: ${snap().subentryCount}${snap().fromCache ? " · cached" : ""}`
                      : "Account unfunded on ledger"}
                  </Text>
                )}
              </If>
            </View>

            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <PrimaryButton label="Refresh" onPress={() => void refreshHorizon()} />
              <PrimaryButton label="Send / Sign" onPress={() => sendMode.set(true)} />
              <SecondaryButton label="Receive QR" onPress={() => receiveMode.set(true)} />
              <If when={network() === "testnet"}>
                <SecondaryButton
                  label="Fund via Friendbot"
                  onPress={() => void fundSelectedTestnetAccount()}
                />
              </If>
              <SecondaryButton
                label="Remove account"
                danger={true}
                onPress={() => deleteSelectedAccount()}
              />
            </View>

            <If when={(snapshot()?.assets.length ?? 0) > 0}>
              <View style={{ gap: 6, paddingTop: 4 }}>
                <Text style={{ fontSize: 13, fontWeight: "600", color: palette().contentSecondary }}>
                  Assets
                </Text>
                <Each of={snapshot()?.assets ?? []} key={(a) => `${a.code}:${a.issuer ?? "native"}`}>
                  {(asset) => (
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        paddingVertical: 6,
                        borderTopWidth: 1,
                        borderColor: palette().border,
                      }}
                    >
                      <Text style={{ color: palette().contentPrimary, fontWeight: "600" }}>
                        {asset().isNative ? "XLM (Native)" : `${asset().code} · ${shortAddress(asset().issuer ?? "")}`}
                      </Text>
                      <Text style={{ color: palette().contentPrimary }}>
                        {discreetMode() ? "••••" : asset().balance}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </Card>
        )}
      </If>

      <If when={accounts().length > 1}>
        <Card gap={8}>
          <SectionTitle title="Accounts on this network" />
          <Each of={accounts()} key={(a) => a.id}>
            {(item) => (
              <SecondaryButton
                label={`${item().label} (${shortAddress(item().address)})${item().id === selectedAccount()?.id ? " ✓" : ""}`}
                onPress={() => selectAccount(item().id)}
              />
            )}
          </Each>
        </Card>
      </If>

      <Card gap={10}>
        <SectionTitle title="Add wallet or watch account" />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <SecondaryButton
            label={addMode() === "watch" ? "Watch G... ✓" : "Watch G..."}
            onPress={() => addMode.set("watch")}
          />
          <SecondaryButton
            label={addMode() === "create" ? "Create new ✓" : "Create new"}
            onPress={() => addMode.set("create")}
          />
          <SecondaryButton
            label={addMode() === "import" ? "Import S... ✓" : "Import S..."}
            onPress={() => addMode.set("import")}
          />
        </View>

        <FieldInput
          label="Account label"
          placeholder="e.g. Main Wallet"
          value={labelInput()}
          onChange={(v) => labelInput.set(v)}
        />

        <If when={addMode() === "watch"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Public Stellar address"
              placeholder="G... or C..."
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
              placeholder="Passcode to protect wallet"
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
              label="Secret key"
              placeholder="S..."
              value={secretInput()}
              masked={true}
              onChange={(v) => secretInput.set(v)}
            />
            <FieldInput
              label="Passcode"
              placeholder="Passcode to protect secret"
              value={passcodeInput()}
              masked={true}
              onChange={(v) => passcodeInput.set(v)}
            />
            <PrimaryButton label="Import protected wallet" onPress={handleImportSecret} />
          </View>
        </If>
      </Card>
    </View>
  );
}
