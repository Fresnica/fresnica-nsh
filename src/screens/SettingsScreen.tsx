import { Text, View, signal } from "nsh";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import {
  addContact,
  contacts,
  dappGrants,
  discreetMode,
  network,
  palette,
  removeContact,
  sdkVersion,
  setNetwork,
  shortAddress,
  storagePersistent,
  themeMode,
  toggleDiscreet,
  toggleTheme,
} from "../state/wallet";

export function SettingsScreen() {
  const contactName = signal("");
  const contactAddress = signal("");
  const contactMemo = signal("");

  const handleAddContact = () => {
    if (addContact(contactName(), contactAddress(), contactMemo())) {
      contactName.set("");
      contactAddress.set("");
      contactMemo.set("");
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <Card gap={10}>
        <SectionTitle
          title="Network & Appearance"
          subtitle="Preferences persisted via NSH Storage; wallets & contacts stored in fresnica-client"
        />
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <SecondaryButton
            label={network() === "testnet" ? "Testnet ✓" : "Testnet"}
            onPress={() => void setNetwork("testnet")}
          />
          <SecondaryButton
            label={network() === "mainnet" ? "Mainnet (read-only) ✓" : "Mainnet (read-only)"}
            onPress={() => void setNetwork("mainnet")}
          />
          <SecondaryButton
            label={themeMode() === "dark" ? "Theme: Dark" : "Theme: Light"}
            onPress={() => void toggleTheme()}
          />
          <SecondaryButton
            label={discreetMode() ? "Discreet: ON" : "Discreet: OFF"}
            onPress={() => void toggleDiscreet()}
          />
        </View>
      </Card>

      <Card gap={10}>
        <SectionTitle title="Address Book (fresnica-client)" />
        <FieldInput
          label="Contact name"
          placeholder="Alice"
          value={contactName()}
          onChange={(v) => contactName.set(v)}
        />
        <FieldInput
          label="Contact Stellar address"
          placeholder="G... or C..."
          value={contactAddress()}
          onChange={(v) => contactAddress.set(v)}
        />
        <FieldInput
          label="Contact memo (optional)"
          placeholder="Default memo"
          value={contactMemo()}
          onChange={(v) => contactMemo.set(v)}
        />
        <PrimaryButton label="Save contact" onPress={handleAddContact} />

        <If
          when={contacts().length > 0}
          else={
            <Text style={{ fontSize: 13, color: palette().contentMuted }}>
              Address book is empty.
            </Text>
          }
        >
          <Each of={contacts()} key={(c) => c.name}>
            {(c) => (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  borderTopWidth: 1,
                  borderColor: palette().border,
                  paddingTop: 8,
                }}
              >
                <View style={{ gap: 2 }}>
                  <Text style={{ fontWeight: "600", color: palette().contentPrimary }}>
                    {c().name}
                  </Text>
                  <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                    {`${shortAddress(c().address)}${c().memo ? ` · memo: ${c().memo}` : ""}`}
                  </Text>
                </View>
                <SecondaryButton
                  label={`Delete ${c().name}`}
                  danger={true}
                  onPress={() => removeContact(c().name)}
                />
              </View>
            )}
          </Each>
        </If>
      </Card>

      <Card gap={6}>
        <SectionTitle title="Native Rust Core & Runtime" />
        <Text style={{ fontSize: 13, color: palette().contentPrimary }}>
          {`Fresnica SDK v${sdkVersion().sdkApiVersion} · Core Client v${sdkVersion().coreClientApiVersion}`}
        </Text>
        <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
          {`Active dApp grants: ${dappGrants().length} · Storage: ${storagePersistent() ? "device-persistent" : "headless-isolated"}`}
        </Text>
      </Card>
    </View>
  );
}
