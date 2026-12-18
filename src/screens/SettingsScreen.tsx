import { Text, View, signal } from "nsh";
import { locale, t } from "../i18n";
import {
  addContact,
  appTheme,
  contacts,
  dappGrants,
  discreetMode,
  network,
  removeContact,
  sdkVersion,
  setDiscreet,
  setLocale,
  setNetwork,
  setThemeMode,
  shortAddress,
  storagePersistent,
  themeMode,
} from "../state/wallet";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SegmentedControl,
  SwitchRow,
} from "../ui/components";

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
      <FresnicaCard gap={10}>
        <SectionTitle
          eyebrow="Preferences"
          title={t("settings.networkAppearance")}
          subtitle="Preferences persisted via NSH Storage; wallets & contacts stored in fresnica-client"
        />
        <SegmentedControl
          options={[
            { id: "testnet", label: "Testnet" },
            { id: "mainnet", label: "Mainnet (read-only)" },
          ]}
          selected={network()}
          onSelect={(next) => void setNetwork(next)}
        />
        <SwitchRow
          label={t("settings.darkTheme")}
          subtitle={themeMode() === "dark" ? "#101312 Dark emerald" : "#F9F9FB Light emerald"}
          checked={themeMode() === "dark"}
          onChange={(checked) => void setThemeMode(checked ? "dark" : "light")}
        />
        <SwitchRow
          label={t("settings.discreet")}
          subtitle="Mask balances across wallet surfaces"
          checked={discreetMode()}
          onChange={(checked) => void setDiscreet(checked)}
        />
        <SegmentedControl
          options={[
            { id: "en", label: "English" },
            { id: "zh", label: "简体中文" },
          ]}
          selected={locale()}
          onSelect={(next) => void setLocale(next)}
        />
      </FresnicaCard>

      <FresnicaCard gap={10}>
        <SectionTitle title={t("settings.addressBook")} />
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
        <FresnicaButton label="Save contact" onPress={handleAddContact} />

        <If
          when={contacts().length > 0}
          else={
            <Text style={{ fontSize: 13, color: appTheme().colors.textTertiary }}>
              Address book is empty.
            </Text>
          }
        >
          <Each of={contacts()} key={(c) => c.name}>
            {(c) => (
              <ListRow
                title={c().name}
                subtitle={`${shortAddress(c().address)}${c().memo ? ` · memo: ${c().memo}` : ""}`}
                actionButton={
                  <FresnicaButton
                    label={`Delete ${c().name}`}
                    variant="danger"
                    compact={true}
                    onPress={() => removeContact(c().name)}
                  />
                }
              />
            )}
          </Each>
        </If>
      </FresnicaCard>

      <FresnicaCard gap={6}>
        <SectionTitle title={t("settings.coreRuntime")} />
        <Text style={{ fontSize: 13, color: appTheme().colors.textPrimary }}>
          {`Fresnica SDK v${sdkVersion().sdkApiVersion} · Core Client v${sdkVersion().coreClientApiVersion}`}
        </Text>
        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
          {`UI Theme: Interface Flow 1.1 · Grants: ${dappGrants().length} · Storage: ${storagePersistent() ? "device-persistent" : "headless-isolated"}`}
        </Text>
      </FresnicaCard>
    </View>
  );
}
