import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { Button } from "nsh/base";
import { Share } from "nsh-extra";
import { locale, t, tAccountCount } from "../i18n";
import { clearSessionLogs, exportSessionLogsText, sessionLogs } from "../state/logger";
import { settingsStack } from "../state/navigation";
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
  revokeDapp,
  sdkVersion,
  selectWallet,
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
  wallets,
  xlmQuoteBusy,
  xlmQuoteError,
} from "../state/wallet";
import type { FiatCurrency } from "../state/valuation";
import type { ThemeAccentId } from "../ui/theme";
import {
  AccountAvatar,
  AppIcon,
  AppSwitchRow,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  SectionTitle,
  SelectPill,
  SelectableChip,
  SettingsIconTile,
  StateView,
  SubpageHeader,
  hapticsEnabled,
  showReserveValue,
  useSystemSeparators,
} from "../ui/components";

function SettingsPageShell(props: { title: string; trailing?: any; children: any }) {
  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader title={props.title} onBack={() => settingsStack.pop()} trailing={props.trailing} />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 16 }}>{props.children}</View>
      </Scroll>
    </View>
  );
}

export function SettingsHomeScreen() {
  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <PrimaryTabHeader title={t("settings.title")} />
      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 28, gap: 14 }}>
          {/* Group 1: Accounts & Address book */}
          <GroupedCard>
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="wallet" />}
              title={t("settings.accounts")}
              value={tAccountCount(wallets().length)}
              navigation={true}
              onPress={() => settingsStack.push("accounts-settings")}
            />
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="bookUser" />}
              title={t("settings.addressBook")}
              navigation={true}
              last={true}
              onPress={() => settingsStack.push("address-book")}
            />
          </GroupedCard>

          {/* Group 2: General & Advanced */}
          <GroupedCard>
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="slidersHorizontal" />}
              title={t("settings.general")}
              value={t("settings.generalDetail")}
              navigation={true}
              onPress={() => settingsStack.push("general-settings")}
            />
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="slidersVertical" />}
              title={t("settings.advanced")}
              value={t("settings.advancedDetail")}
              navigation={true}
              last={true}
              onPress={() => settingsStack.push("advanced-settings")}
            />
          </GroupedCard>

          {/* Group 3: Security, Privacy, Connected dApps */}
          <GroupedCard>
            <If when={wallets().some((w) => w.protected)}>
              <ListRow
                appearance="settings"
                leading={<SettingsIconTile name="lock" />}
                title={t("settings.lockNow")}
                onPress={lockAppNow}
              />
            </If>
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="shieldCheck" />}
              title={t("settings.security")}
              navigation={true}
              onPress={() => settingsStack.push("security-settings")}
            />
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="eyeOff" />}
              title={t("settings.privacy")}
              navigation={true}
              onPress={() => settingsStack.push("privacy-settings")}
            />
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="link2" />}
              title={t("settings.connectedDapps")}
              navigation={true}
              last={true}
              onPress={() => settingsStack.push("connected-dapps")}
            />
          </GroupedCard>

          {/* Group 4: Support, Terms, About */}
          <GroupedCard>
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="circleHelp" />}
              title={t("settings.support")}
              navigation={true}
              onPress={() => settingsStack.push("support")}
            />
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="fileText" />}
              title={t("settings.terms")}
              navigation={true}
              onPress={() => settingsStack.push("terms")}
            />
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="info" />}
              title={t("settings.about")}
              navigation={true}
              last={true}
              onPress={() => settingsStack.push("about")}
            />
          </GroupedCard>
        </View>
      </Scroll>
    </View>
  );
}

export function AccountsSettingsPage() {
  return (
    <SettingsPageShell
      title={t("settings.accounts")}
      trailing={
        <IconButton
          icon="plus"
          accessibilityLabel={t("home.addWallet")}
          onPress={() => settingsStack.push("add-account")}
        />
      }
    >
      <If
        when={wallets().length > 0}
        else={<StateView icon="wallet" title="No accounts" message="Tap + to create or import a wallet." />}
      >
        <GroupedCard>
          <Each of={wallets()} key={(w) => `${w.network}:${w.name}`}>
            {(w) => (
              <ListRow
                leading={<AccountAvatar address={w().address} size={40} />}
                title={w().name}
                subtitle={`${shortAddress(w().address)} · ${w().protected ? t("common.protected") : t("common.watchOnly")}`}
                navigation={true}
                onPress={() => {
                  selectWallet(w().name);
                  settingsStack.push("account-details");
                }}
              />
            )}
          </Each>
        </GroupedCard>
      </If>
      <FresnicaButton
        label={t("home.addWallet")}
        variant="secondary"
        icon="plus"
        onPress={() => settingsStack.push("add-account")}
      />
    </SettingsPageShell>
  );
}

export function AddressBookPage() {
  const cName = signal("");
  const cAddr = signal("");
  const cMemo = signal("");
  const addOpen = signal(false);

  return (
    <SettingsPageShell
      title={t("settings.addressBook")}
      trailing={
        <IconButton icon="plus" accessibilityLabel="Add contact" onPress={() => addOpen.set(true)} />
      }
    >
      <If
        when={contacts().length > 0}
        else={
          <StateView
            icon="bookUser"
            title="No saved contacts"
            message="Tap + to save frequently used Stellar addresses."
          />
        }
      >
        <GroupedCard>
          <Each of={contacts()} key={(c) => c.name}>
            {(c) => (
              <ListRow
                leading={<AccountAvatar address={c().address} size={36} />}
                title={c().name}
                subtitle={`${shortAddress(c().address)}${c().memo ? ` · Memo: ${c().memo}` : ""}`}
                trailing={
                  <IconButton
                    icon="trash2"
                    size={17}
                    color={appTheme().colors.negative}
                    accessibilityLabel={`Delete ${c().name}`}
                    onPress={() => removeContact(c().name)}
                  />
                }
              />
            )}
          </Each>
        </GroupedCard>
      </If>

      <BottomSheet open={addOpen()} title="Add contact" onClose={() => addOpen.set(false)}>
        <FieldInput label="Contact name" placeholder="Alice" value={cName()} onChange={(v) => cName.set(v)} />
        <FieldInput label="Public address (G...)" placeholder="G..." value={cAddr()} onChange={(v) => cAddr.set(v)} />
        <FieldInput label="Default memo (optional)" placeholder="Memo" value={cMemo()} onChange={(v) => cMemo.set(v)} />
        <FresnicaButton
          label="Save contact"
          onPress={() => {
            if (addContact(cName(), cAddr(), cMemo())) {
              cName.set("");
              cAddr.set("");
              cMemo.set("");
              addOpen.set(false);
            }
          }}
        />
      </BottomSheet>
    </SettingsPageShell>
  );
}

export function GeneralSettingsPage() {
  const themeSheetOpen = signal(false);
  const langSheetOpen = signal(false);
  const currencySheetOpen = signal(false);

  const quoteRateLabel = computed(() => {
    const q = freshXlmQuote();
    if (!q) return xlmQuoteBusy() ? "Updating..." : "Unavailable";
    return `1 XLM ≈ ${formatUnitRate(q.rate, fiatCurrency())}`;
  });

  const quoteSubtext = computed(() => {
    const q = freshXlmQuote();
    if (q) return `${q.source} · Live quote`;
    if (xlmQuoteError()) return xlmQuoteError()!;
    return "Tap to refresh from CoinGecko";
  });

  const accentOptions: { id: ThemeAccentId; label: string }[] = [
    { id: "emerald", label: "Emerald" },
    { id: "ocean", label: "Ocean" },
    { id: "violet", label: "Violet" },
    { id: "amber", label: "Amber" },
  ];

  return (
    <SettingsPageShell title={t("settings.general")}>
      {/* Group 1: Theme, Language, Display currency & Quote */}
      <GroupedCard>
        <ListRow
          appearance="settings"
          title={t("settings.theme")}
          value={themeMode() === "dark" ? t("settings.dark") : t("settings.light")}
          navigation={true}
          onPress={() => themeSheetOpen.set(true)}
        />
        <ListRow
          appearance="settings"
          title={t("settings.language")}
          value={locale() === "zh" ? "简体中文" : "English"}
          navigation={true}
          onPress={() => langSheetOpen.set(true)}
        />
        <ListRow
          appearance="settings"
          title={t("settings.displayCurrency")}
          trailing={
            <SelectPill
              label={fiatCurrency()}
              accessibilityLabel={`Currency ${fiatCurrency()}`}
              onPress={() => currencySheetOpen.set(true)}
            />
          }
        />
        <Button
          accessibilityLabel="Refresh quote"
          onPress={() => void refreshXlmQuote(true)}
          style={{ paddingHorizontal: 14, paddingVertical: 13, gap: 4 }}
        >
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text style={{ fontSize: 14, color: appTheme().colors.textSecondary }}>
              {t("settings.approxXlm")}
            </Text>
            <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
              {quoteRateLabel()}
            </Text>
          </View>
          <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
            {t("settings.approxXlmNote")}
          </Text>
          <Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>
            {quoteSubtext()}
          </Text>
        </Button>
      </GroupedCard>

      {/* Group 2: Toggles matching official General screen */}
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.haptics")}
          checked={hapticsEnabled()}
          onChange={(v) => hapticsEnabled.set(v)}
        />
        <AppSwitchRow
          title={t("settings.separators")}
          subtitle={t("settings.separatorsNote")}
          checked={useSystemSeparators()}
          onChange={(v) => useSystemSeparators.set(v)}
        />
        <AppSwitchRow
          title={t("settings.showReserve")}
          checked={showReserveValue()}
          last={true}
          onChange={(v) => showReserveValue.set(v)}
        />
      </GroupedCard>

      <BottomSheet open={themeSheetOpen()} title={t("settings.theme")} onClose={() => themeSheetOpen.set(false)}>
        <GroupedCard>
          <ListRow
            title={t("settings.light")}
            selected={themeMode() === "light"}
            trailing={<If when={themeMode() === "light"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setThemeMode("light"); }}
          />
          <ListRow
            title={t("settings.dark")}
            selected={themeMode() === "dark"}
            last={true}
            trailing={<If when={themeMode() === "dark"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setThemeMode("dark"); }}
          />
        </GroupedCard>
        <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textSecondary }}>
          {t("settings.accent")}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Each of={accentOptions} key={(a) => a.id}>
            {(a) => (
              <SelectableChip
                label={a().label}
                selected={accentTheme() === a().id}
                onPress={() => void setAccentTheme(a().id)}
              />
            )}
          </Each>
        </View>
      </BottomSheet>

      <BottomSheet open={langSheetOpen()} title={t("settings.language")} onClose={() => langSheetOpen.set(false)}>
        <GroupedCard>
          <ListRow
            title="English"
            selected={locale() === "en"}
            trailing={<If when={locale() === "en"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setLocale("en"); langSheetOpen.set(false); }}
          />
          <ListRow
            title="简体中文"
            selected={locale() === "zh"}
            last={true}
            trailing={<If when={locale() === "zh"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setLocale("zh"); langSheetOpen.set(false); }}
          />
        </GroupedCard>
      </BottomSheet>

      <BottomSheet open={currencySheetOpen()} title={t("settings.displayCurrency")} onClose={() => currencySheetOpen.set(false)}>
        <GroupedCard>
          <Each of={["USD", "EUR", "CNY"] as FiatCurrency[]} key={(c) => c}>
            {(cur) => (
              <ListRow
                title={cur()}
                selected={fiatCurrency() === cur()}
                last={cur() === "CNY"}
                trailing={<If when={fiatCurrency() === cur()}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
                onPress={() => {
                  void setFiatCurrency(cur());
                  void refreshXlmQuote(true);
                  currencySheetOpen.set(false);
                }}
              />
            )}
          </Each>
        </GroupedCard>
      </BottomSheet>
    </SettingsPageShell>
  );
}

export function AdvancedSettingsPage() {
  const horizonInput = signal(networkConfig()?.horizonUrl ?? "");
  const rpcInput = signal(networkConfig()?.rpcUrl ?? "");
  const logsOpen = signal(false);
  const devMsg = signal<string | null>(null);

  return (
    <SettingsPageShell title={t("settings.advanced")}>
      <GroupedCard>
        <ListRow
          appearance="settings"
          title={t("network.testnetFull")}
          selected={network() === "testnet"}
          trailing={<If when={network() === "testnet"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
          onPress={() => void setNetwork("testnet")}
        />
        <ListRow
          appearance="settings"
          title={t("network.mainnetFull")}
          subtitle={t("network.mainnetHint")}
          selected={network() === "mainnet"}
          last={true}
          trailing={<If when={network() === "mainnet"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
          onPress={() => void setNetwork("mainnet")}
        />
      </GroupedCard>

      <GroupedCard>
        <AppSwitchRow
          title={t("settings.developerMode")}
          subtitle="Show custom node endpoints, Mainnet write gate & logs"
          checked={developerMode()}
          last={!developerMode()}
          onChange={(v) => void setDeveloperMode(v)}
        />
        <If when={developerMode()}>
          <View>
            <AppSwitchRow
              title="Enable Mainnet signing"
              subtitle="Use extreme caution with real funds"
              checked={mainnetWriteEnabled()}
              onChange={(v) => {
                setMainnetWriteAllowed(v);
                devMsg.set(v ? "Mainnet signing enabled" : "Mainnet locked to read-only");
              }}
            />
            <ListRow
              appearance="settings"
              title="Session logs"
              value={`${sessionLogs().length} entries`}
              navigation={true}
              last={true}
              onPress={() => logsOpen.set(true)}
            />
          </View>
        </If>
      </GroupedCard>

      <If when={developerMode()}>
        <FresnicaCard gap={10}>
          <SectionTitle title="Custom endpoints" />
          <FieldInput
            label="Horizon URL"
            placeholder="https://horizon-testnet.stellar.org"
            value={horizonInput()}
            onChange={(v) => horizonInput.set(v)}
          />
          <FieldInput
            label="Soroban RPC URL"
            placeholder="https://soroban-testnet.stellar.org"
            value={rpcInput()}
            onChange={(v) => rpcInput.set(v)}
          />
          <FresnicaButton
            label="Save endpoints"
            variant="secondary"
            onPress={() => {
              try {
                const cfg = setCustomEndpoints(horizonInput(), rpcInput());
                devMsg.set(`Saved endpoints for ${cfg.network}`);
              } catch (err) {
                devMsg.set(String(err));
              }
            }}
          />
          <If when={devMsg()}>
            {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{m()}</Text>}
          </If>
        </FresnicaCard>
      </If>

      <BottomSheet open={logsOpen()} title="Session Logs" onClose={() => logsOpen.set(false)}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <FresnicaButton
            label="Copy"
            variant="secondary"
            compact={true}
            icon="copy"
            onPress={() => {
              void Clipboard.writeText(exportSessionLogsText());
              statusBanner.set("Copied session logs");
            }}
          />
          <FresnicaButton
            label="Share"
            variant="secondary"
            compact={true}
            icon="share2"
            onPress={() => {
              void Share.show({ title: "Fresnica Session Logs", text: exportSessionLogsText() }).catch(() => {
                void Clipboard.writeText(exportSessionLogsText());
                statusBanner.set("Copied logs (share sheet unavailable)");
              });
            }}
          />
          <FresnicaButton label="Clear" variant="danger" compact={true} onPress={clearSessionLogs} />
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
      </BottomSheet>
    </SettingsPageShell>
  );
}

export function SecuritySettingsPage() {
  return (
    <SettingsPageShell title={t("settings.security")}>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.appLock")}
          subtitle="Require wallet passcode when launching or resuming"
          checked={appLockEnabled()}
          onChange={(checked) => void setAppLockEnabled(checked)}
        />
        <AppSwitchRow
          title={t("settings.bioTxSigning")}
          subtitle="Use biometrics for reviewed payments, swaps, offers & dApps"
          checked={biometricTxSigningEnabled()}
          last={true}
          onChange={(checked) => void setBiometricTxSigningEnabled(checked)}
        />
      </GroupedCard>
      <FresnicaButton
        label={t("settings.lockNow")}
        variant="secondary"
        icon="lock"
        onPress={lockAppNow}
      />
    </SettingsPageShell>
  );
}

export function PrivacySettingsPage() {
  return (
    <SettingsPageShell title={t("settings.privacy")}>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.discreet")}
          subtitle="Mask balances and fiat valuations across wallet surfaces"
          checked={discreetMode()}
          last={true}
          onChange={(checked) => void setDiscreet(checked)}
        />
      </GroupedCard>
    </SettingsPageShell>
  );
}

export function ConnectedDappsPage() {
  return (
    <SettingsPageShell title={t("settings.connectedDapps")}>
      <If
        when={dappGrants().length > 0}
        else={<StateView icon="link2" title={t("dapps.emptyMyApps")} message="Approved dApp sites will appear here." />}
      >
        <GroupedCard>
          <Each of={dappGrants()} key={(g) => `${g.walletName}:${g.origin}`}>
            {(grant) => (
              <ListRow
                title={grant().origin}
                subtitle={grant().scopes.join(", ")}
                trailing={
                  <FresnicaButton
                    label="Revoke"
                    variant="danger"
                    compact={true}
                    onPress={() => revokeDapp(grant().origin)}
                  />
                }
              />
            )}
          </Each>
        </GroupedCard>
      </If>
    </SettingsPageShell>
  );
}

export function SupportPage() {
  return (
    <SettingsPageShell title={t("settings.support")}>
      <GroupedCard>
        <ListRow
          appearance="settings"
          title="Report an issue"
          subtitle="Export redacted session logs under Advanced settings"
          last={true}
          onPress={() => settingsStack.push("advanced-settings")}
          navigation={true}
        />
      </GroupedCard>
    </SettingsPageShell>
  );
}

export function TermsPage() {
  return (
    <SettingsPageShell title={t("settings.terms")}>
      <FresnicaCard gap={8}>
        <SectionTitle title="Self-custody notice" />
        <Text style={{ fontSize: 14, lineHeight: 20, color: appTheme().colors.textSecondary }}>
          Fresnica is a non-custodial Stellar wallet. Your recovery phrase and secret keys stay encrypted on this device and cannot be recovered if lost.
        </Text>
      </FresnicaCard>
    </SettingsPageShell>
  );
}

export function AboutPage() {
  return (
    <SettingsPageShell title={t("settings.about")}>
      <GroupedCard>
        <ListRow appearance="settings" title="Version" value="0.10.0" />
        <ListRow appearance="settings" title="Wallet SDK" value={`v${sdkVersion().sdkApiVersion}`} />
        <ListRow
          appearance="settings"
          title="Appearance"
          value={`${themeMode() === "dark" ? "Dark" : "Light"} · ${accentTheme()}`}
        />
        <ListRow appearance="settings" title="Biometrics" value={biometricsAvailable() ? "Available" : "Unavailable"} />
        <ListRow
          appearance="settings"
          title="Storage"
          value={storagePersistent() ? "Device persistent" : "Isolated"}
          last={true}
        />
      </GroupedCard>
    </SettingsPageShell>
  );
}
