import { Clipboard, Text, View, signal } from "nsh";
import { Share } from "nsh-extra";
import { locale, t } from "../i18n";
import { clearSessionLogs, exportSessionLogsText, sessionLogs } from "../state/logger";
import {
  accentTheme,
  addContact,
  appLockEnabled,
  appTheme,
  biometricTxSigningEnabled,
  biometricsAvailable,
  contacts,
  dappGrants,
  developerMode,
  discreetMode,
  fiatCurrency,
  formatUnitRate,
  freshXlmQuote,
  lockAppNow,
  mainnetWriteEnabled,
  network,
  networkConfig,
  refreshXlmQuote,
  removeContact,
  sdkVersion,
  setAccentTheme,
  setAppLockEnabled,
  setBiometricTxSigningEnabled,
  setCustomEndpoints,
  setDeveloperMode,
  setDiscreet,
  setFiatCurrency,
  setLocale,
  setMainnetWriteAllowed,
  setNetwork,
  setThemeMode,
  shortAddress,
  statusBanner,
  storagePersistent,
  themeMode,
  xlmQuoteBusy,
  xlmQuoteError,
} from "../state/wallet";
import {
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SegmentedControl,
  SelectableChip,
  SwitchRow,
} from "../ui/components";

export function SettingsScreen() {
  const contactName = signal("");
  const contactAddress = signal("");
  const contactMemo = signal("");

  const customHorizon = signal(networkConfig()?.customHorizonUrl ?? "");
  const customRpc = signal(networkConfig()?.customRpcUrl ?? "");
  const devMsg = signal<string | null>(null);
  const logsOpen = signal(false);

  const handleAddContact = () => {
    if (addContact(contactName(), contactAddress(), contactMemo())) {
      contactName.set("");
      contactAddress.set("");
      contactMemo.set("");
    }
  };

  const handleApplyNodes = () => {
    devMsg.set(null);
    try {
      const cfg = setCustomEndpoints(customHorizon(), customRpc());
      devMsg.set(`Active Horizon: ${cfg.horizonUrl}`);
    } catch (err) {
      devMsg.set(err instanceof Error ? err.message : String(err));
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
            { id: "mainnet", label: "Mainnet" },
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
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
            Accent Theme Seed
          </Text>
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            <SelectableChip label="Emerald" selected={accentTheme() === "emerald"} onPress={() => void setAccentTheme("emerald")} />
            <SelectableChip label="Ocean" selected={accentTheme() === "ocean"} onPress={() => void setAccentTheme("ocean")} />
            <SelectableChip label="Violet" selected={accentTheme() === "violet"} onPress={() => void setAccentTheme("violet")} />
            <SelectableChip label="Amber" selected={accentTheme() === "amber"} onPress={() => void setAccentTheme("amber")} />
          </View>
        </View>
        <SegmentedControl
          options={[
            { id: "en", label: "English" },
            { id: "zh", label: "简体中文" },
          ]}
          selected={locale()}
          onSelect={(next) => void setLocale(next)}
        />
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
            {t("settings.fiatCurrency")}
          </Text>
          <SegmentedControl
            options={[
              { id: "USD", label: "USD" },
              { id: "EUR", label: "EUR" },
              { id: "CNY", label: "CNY" },
            ]}
            selected={fiatCurrency()}
            onSelect={(next) => void setFiatCurrency(next)}
          />
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <If
              when={freshXlmQuote()}
              else={
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary, flex: 1 }}>
                  {xlmQuoteBusy()
                    ? "Fetching XLM quote..."
                    : xlmQuoteError()
                      ? `${t("home.fiatUnavailable")} (offline or rate-limited)`
                      : "Fiat quote not loaded"}
                </Text>
              }
            >
              {(q) => (
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary, flex: 1 }}>
                  {`1 XLM ≈ ${formatUnitRate(q().rate, q().currency)} ${q().currency} · ${q().source}`}
                </Text>
              )}
            </If>
            <FresnicaButton
              label={xlmQuoteBusy() ? "..." : "Refresh quote"}
              variant="secondary"
              compact={true}
              disabled={xlmQuoteBusy()}
              onPress={() => void refreshXlmQuote(true)}
            />
          </View>
        </View>
      </FresnicaCard>

      <FresnicaCard gap={10}>
        <SectionTitle eyebrow="Protection" title="Security & App Lock" />
        <SwitchRow
          label="App Lock"
          subtitle="Require wallet passcode when launching or locking"
          checked={appLockEnabled()}
          onChange={(checked) => void setAppLockEnabled(checked)}
        />
        <FresnicaButton label="Lock App now" variant="secondary" compact={true} onPress={lockAppNow} />
        <SwitchRow
          label="Biometric Transaction Signing"
          subtitle="Use biometrics for reviewed payments, swaps, offers & dApps"
          checked={biometricTxSigningEnabled()}
          onChange={(checked) => void setBiometricTxSigningEnabled(checked)}
        />
        <SwitchRow
          label="Allow Mainnet Signing"
          subtitle="Off by default for safety; enables Mainnet write operations"
          checked={mainnetWriteEnabled()}
          onChange={(checked) => setMainnetWriteAllowed(checked)}
        />
      </FresnicaCard>

      <FresnicaCard gap={10}>
        <SectionTitle eyebrow="Diagnostics" title="Developer Mode" />
        <SwitchRow
          label="Developer Mode (Custom Nodes & Logs)"
          subtitle="Configure HTTPS Horizon/RPC overrides and inspect redacted logs"
          checked={developerMode()}
          onChange={(checked) => void setDeveloperMode(checked)}
        />
        <If when={developerMode()}>
          <View style={{ gap: 8 }}>
            <FieldInput
              label="Custom Horizon URL (optional)"
              placeholder="https://horizon-testnet.stellar.org"
              value={customHorizon()}
              onChange={(v) => customHorizon.set(v)}
            />
            <FieldInput
              label="Custom Soroban RPC URL (optional)"
              placeholder="https://soroban-testnet.stellar.org"
              value={customRpc()}
              onChange={(v) => customRpc.set(v)}
            />
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <FresnicaButton label="Apply node URLs" variant="secondary" compact={true} onPress={handleApplyNodes} />
              <FresnicaButton label="Open Session Logs" variant="secondary" compact={true} onPress={() => logsOpen.set(true)} />
            </View>
            <If when={devMsg()}>
              {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{m()}</Text>}
            </If>
          </View>
        </If>
      </FresnicaCard>

      <FresnicaCard gap={10}>
        <SectionTitle title={t("settings.addressBook")} />
        <FieldInput label="Contact name" placeholder="Alice" value={contactName()} onChange={(v) => contactName.set(v)} />
        <FieldInput label="Contact Stellar address" placeholder="G... or C..." value={contactAddress()} onChange={(v) => contactAddress.set(v)} />
        <FieldInput label="Contact memo (optional)" placeholder="Default memo" value={contactMemo()} onChange={(v) => contactMemo.set(v)} />
        <FresnicaButton label="Save contact" onPress={handleAddContact} />
        <If
          when={contacts().length > 0}
          else={<Text style={{ fontSize: 13, color: appTheme().colors.textTertiary }}>Address book is empty.</Text>}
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
          {`Fresnica v0.7.0 · SDK v${sdkVersion().sdkApiVersion} · Core Client v${sdkVersion().coreClientApiVersion} · NSH 0.10.1`}
        </Text>
        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
          {`UI: Interface Flow 1.1 (${accentTheme()}) · Biometrics: ${biometricsAvailable() ? "available" : "unavailable"} · Grants: ${dappGrants().length} · Storage: ${storagePersistent() ? "device-persistent" : "headless-isolated"}`}
        </Text>
      </FresnicaCard>

      <BottomSheet open={logsOpen()} title="Session Logs (Redacted)" onClose={() => logsOpen.set(false)}>
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <FresnicaButton
              label="Copy logs"
              variant="secondary"
              compact={true}
              onPress={() => {
                void Clipboard.writeText(exportSessionLogsText());
                statusBanner.set("Copied redacted session logs");
              }}
            />
            <FresnicaButton
              label="Share logs"
              variant="secondary"
              compact={true}
              onPress={() => {
                void Share.show({ title: "Fresnica Session Logs", text: exportSessionLogsText() }).catch(() => {
                  void Clipboard.writeText(exportSessionLogsText());
                  statusBanner.set("Copied logs (share sheet unavailable)");
                });
              }}
            />
            <FresnicaButton label="Clear logs" variant="danger" compact={true} onPress={clearSessionLogs} />
          </View>
          <If
            when={sessionLogs().length > 0}
            else={<Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>No session logs recorded.</Text>}
          >
            <Each of={sessionLogs().slice(0, 15)} key={(l) => String(l.id)}>
              {(entry) => (
                <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                  {`[${entry().ts}] [${entry().category}] ${entry().message}`}
                </Text>
              )}
            </Each>
          </If>
        </View>
      </BottomSheet>
    </View>
  );
}
