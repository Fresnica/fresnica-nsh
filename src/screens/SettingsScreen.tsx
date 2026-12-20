import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { supportsActivityFexShortcut } from "../core/ref/generalPreferences";
import { Button } from "nsh/base";
import { Share } from "nsh-extra";
import { locale, t, tAccountCount } from "../i18n";
import { clearSessionLogs, exportSessionLogsText, sessionId, sessionLogs } from "../state/logger";
import { settingsStack } from "../state/navigation";
import {
  accentTheme,
  activityFexShortcut,
  privacyShieldCaps,
  screenCaptureProtectionEnabled,
  setActivityFexShortcut,
  setScreenCaptureProtection,
  addContact,
  addHorizonNode,
  appLockEnabled,
  appTheme,
  autoLockTimeoutSec,
  biometricTxSigningEnabled,
  biometricsAvailable,
  contacts,
  dappGrants,
  developerMode,
  discreetMode,
  fiatCurrency,
  formatUnitRate,
  freshXlmQuote,
  hiddenWallets,
  lockAppNow,
  network,
  networkConfig,
  networkNodes,
  nodeProbeKey,
  nodeProbeResults,
  probeHorizonNode,
  refreshNetworkNodes,
  refreshXlmQuote,
  remoteDappIconsEnabled,
  removeContact,
  removeHorizonNode,
  revokeDapp,
  sdkVersion,
  selectHorizonNode,
  selectWallet,
  setAccentTheme,
  setAppLockEnabled,
  setAutoLockTimeoutSec,
  setBiometricTxSigningEnabled,
  setCustomEndpoints,
  setDeveloperMode,
  setDiscreet,
  setFiatCurrency,
  setHapticsEnabled,
  setLocale,
  setRemoteDappIconsEnabled,
  setShowReserveValue,
  setThemeMode,
  setUseSystemSeparators,
  shortAddress,
  statusBanner,
  storagePersistent,
  themeMode,
  updateContact,
  visibleWallets,
  walletDisplayName,
  wallets,
  xlmQuoteBusy,
  xlmQuoteError,
} from "../state/wallet";
import type { NetworkId } from "../types";
import type { FiatCurrency } from "../state/valuation";
import type { ThemeAccentId } from "../ui/theme";
import {
  AccountAvatar,
  AppIcon,
  AppSwitchRow,
  BottomSheet,
  CopyAddressButton,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  SearchBar,
  SectionTitle,
  SelectPill,
  SelectableChip,
  SettingsIconTile,
  StateView,
  StatusPill,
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
  const showHidden = signal(false);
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
        <View style={{ gap: 14 }}>
          <If when={visibleWallets().length > 0}>
            <GroupedCard>
              <Each of={visibleWallets()} key={(w) => w.name}>
                {(w) => (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      gap: 12,
                      borderBottomWidth: 1,
                      borderBottomColor: appTheme().colors.separatorSubtle,
                      backgroundColor: appTheme().colors.surface,
                    }}
                  >
                    <Button
                      accessibilityLabel={walletDisplayName(w())}
                      onPress={() => {
                        selectWallet(w().name);
                        settingsStack.push("account-details");
                      }}
                      style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12 }}
                    >
                      <AccountAvatar address={w().address} size={42} />
                      <View style={{ flex: 1, gap: 3 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                            {walletDisplayName(w())}
                          </Text>
                          <StatusPill
                            label={w().protected ? t("common.protected") : t("common.readOnly")}
                            tone={w().protected ? "primary" : "neutral"}
                          />
                        </View>
                        <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                          {shortAddress(w().address)}
                        </Text>
                      </View>
                      <AppIcon name="chevronRight" size={16} color={appTheme().colors.textTertiary} strokeWidth={2} />
                    </Button>
                    <CopyAddressButton address={w().address} label={`Copy ${walletDisplayName(w())}`} />
                  </View>
                )}
              </Each>
            </GroupedCard>
          </If>

          <If when={hiddenWallets().length > 0}>
            <View style={{ gap: 8 }}>
              <FresnicaButton
                label={`${t("account.hiddenSection")} (${hiddenWallets().length})`}
                variant="secondary"
                icon={showHidden() ? "eyeOff" : "eye"}
                onPress={() => showHidden.set(!showHidden())}
              />
              <If when={showHidden()}>
                <GroupedCard>
                  <Each of={hiddenWallets()} key={(w) => `hidden:${w.name}`}>
                    {(w) => (
                      <ListRow
                        leading={<AccountAvatar address={w().address} size={38} />}
                        title={walletDisplayName(w())}
                        subtitle={`${shortAddress(w().address)} · ${t("account.hidden")}`}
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
            </View>
          </If>
        </View>
      </If>
    </SettingsPageShell>
  );
}

export function AddressBookPage() {
  const cName = signal("");
  const cAddr = signal("");
  const cMemo = signal("");
  const editingName = signal<string | null>(null);
  const search = signal("");
  const addOpen = signal(false);

  const filteredContacts = computed(() => {
    const q = search().trim().toLowerCase();
    if (!q) return contacts();
    return contacts().filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.address.toLowerCase().includes(q) ||
        (c.memo ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <SettingsPageShell
      title={t("settings.addressBook")}
      trailing={
        <IconButton
          icon="plus"
          accessibilityLabel={t("contact.add")}
          onPress={() => {
            editingName.set(null);
            cName.set("");
            cAddr.set("");
            cMemo.set("");
            addOpen.set(true);
          }}
        />
      }
    >
      <SearchBar
        value={search()}
        placeholder={t("settings.searchContacts")}
        onChange={(v) => search.set(v)}
      />

      <If
        when={filteredContacts().length > 0}
        else={
          <View style={{ paddingTop: 48, alignItems: "center", gap: 12, paddingHorizontal: 24 }}>
            <View
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: appTheme().colors.surface,
                borderWidth: 1,
                borderColor: appTheme().colors.separatorSubtle,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <AppIcon name="bookUser" size={20} color={appTheme().colors.textSecondary} />
            </View>
            <Text style={{ fontSize: 18, fontWeight: "700", color: appTheme().colors.textPrimary }}>
              {contacts().length === 0 ? t("settings.noContacts") : "No matching contacts"}
            </Text>
            <Text
              style={{
                fontSize: 14,
                lineHeight: 20,
                color: appTheme().colors.textSecondary,
                textAlign: "center",
              }}
            >
              {t("settings.noContactsDesc")}
            </Text>
          </View>
        }
      >
        <GroupedCard>
          <Each of={filteredContacts()} key={(c) => c.name}>
            {(c) => (
              <ListRow
                leading={<AccountAvatar address={c().address} size={38} />}
                title={c().name}
                subtitle={`${shortAddress(c().address)}${c().memo ? ` · Memo: ${c().memo}` : ""}`}
                trailing={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <IconButton
                      icon="pencil"
                      size={16}
                      accessibilityLabel={`Edit ${c().name}`}
                      onPress={() => {
                        editingName.set(c().name);
                        cName.set(c().name);
                        cAddr.set(c().address);
                        cMemo.set(c().memo ?? "");
                        addOpen.set(true);
                      }}
                    />
                    <IconButton
                      icon="trash2"
                      size={17}
                      color={appTheme().colors.negative}
                      accessibilityLabel={`Delete ${c().name}`}
                      onPress={() => removeContact(c().name)}
                    />
                  </View>
                }
              />
            )}
          </Each>
        </GroupedCard>
      </If>

      <BottomSheet
        open={addOpen()}
        title={editingName() ? t("contact.edit") : t("contact.add")}
        onClose={() => addOpen.set(false)}
      >
        <FieldInput label="Contact name" placeholder="Alice" value={cName()} onChange={(v) => cName.set(v)} />
        <FieldInput label="Public address (G...)" placeholder="G..." value={cAddr()} onChange={(v) => cAddr.set(v)} />
        <FieldInput label="Default memo (optional)" placeholder="Memo" value={cMemo()} onChange={(v) => cMemo.set(v)} />
        <FresnicaButton
          label="Save contact"
          onPress={() => {
            const old = editingName();
            const ok = old
              ? updateContact(old, cName(), cAddr(), cMemo())
              : addContact(cName(), cAddr(), cMemo());
            if (ok) {
              editingName.set(null);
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
        <If when={supportsActivityFexShortcut(locale())}>
          <AppSwitchRow
            title={t("settings.activityFexShortcut")}
            checked={activityFexShortcut() ?? true}
            onChange={(checked) => void setActivityFexShortcut(checked)}
          />
        </If>
        <ListRow
          appearance="settings"
          title={t("settings.language")}
          value={locale() === "zh" ? "简体中文" : locale() === "zh-TW" ? "繁體中文" : "English"}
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
          onChange={(v) => void setHapticsEnabled(v)}
        />
        <AppSwitchRow
          title={t("settings.separators")}
          subtitle={t("settings.separatorsNote")}
          checked={useSystemSeparators()}
          onChange={(v) => void setUseSystemSeparators(v)}
        />
        <AppSwitchRow
          title={t("settings.showReserve")}
          checked={showReserveValue()}
          last={true}
          onChange={(v) => void setShowReserveValue(v)}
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
            trailing={<If when={locale() === "zh"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setLocale("zh"); langSheetOpen.set(false); }}
          />
          <ListRow
            title="繁體中文"
            selected={locale() === "zh-TW"}
            last={true}
            trailing={<If when={locale() === "zh-TW"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setLocale("zh-TW"); langSheetOpen.set(false); }}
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

function mapNetworkNodeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("invalid-endpoint")) return t("network.errInvalid");
  if (msg.includes("duplicate-node")) return t("network.errDuplicate");
  if (msg.includes("node-limit")) return t("network.errLimit");
  if (msg.includes("wrong-network")) return t("network.errWrongNetwork");
  if (msg.includes("node-unavailable")) return t("network.errUnavailable");
  if (msg.includes("built-in-node")) return t("network.errBuiltIn");
  return msg;
}

export function NetworkSettingsPage() {
  refreshNetworkNodes();
  const addNet = signal<NetworkId | null>(null);
  const endpointInput = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const addedReady = signal<{ net: NetworkId; endpoint: string } | null>(null);
  const removeTarget = signal<{ net: NetworkId; endpoint: string } | null>(null);
  const switchTarget = signal<{ net: NetworkId; endpoint: string } | null>(null);

  const visibleNets = computed<NetworkId[]>(() =>
    developerMode() ? ["mainnet", "testnet"] : ["mainnet"],
  );

  const nodesFor = (net: NetworkId): string[] => {
    const state = networkNodes();
    if (!state) {
      return [net === "mainnet" ? "https://horizon.stellar.org" : "https://horizon-testnet.stellar.org"];
    }
    const grp = state[net];
    return [grp.defaultEndpoint, ...grp.customNodes];
  };

  const defaultFor = (net: NetworkId): string => {
    const state = networkNodes();
    return state
      ? state[net].defaultEndpoint
      : net === "mainnet"
        ? "https://horizon.stellar.org"
        : "https://horizon-testnet.stellar.org";
  };

  const activeFor = (net: NetworkId): string => {
    const state = networkNodes();
    return state ? state[net].activeEndpoint : defaultFor(net);
  };

  const healthLabel = (net: NetworkId, endpoint: string): string | null => {
    const res = nodeProbeResults()[nodeProbeKey(net, endpoint)];
    if (!res) return null;
    if (res.status === "reachable") {
      const ledger = res.latestLedger ? ` · #${res.latestLedger}` : "";
      return `${t("network.reachable")} · ${res.latencyMs} ms${ledger}`;
    }
    if (res.status === "wrong-network") return t("network.wrongNetwork");
    return t("network.unavailable");
  };

  const handleProbe = async (net: NetworkId, endpoint: string) => {
    busy.set(true);
    errMsg.set(null);
    try {
      await probeHorizonNode(net, endpoint);
    } catch (err) {
      errMsg.set(mapNetworkNodeError(err));
    } finally {
      busy.set(false);
    }
  };

  const handleAdd = async () => {
    const net = addNet();
    if (!net) return;
    busy.set(true);
    errMsg.set(null);
    try {
      const added = await addHorizonNode(net, endpointInput());
      endpointInput.set("");
      addedReady.set({ net, endpoint: added.endpoint });
    } catch (err) {
      errMsg.set(mapNetworkNodeError(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <SettingsPageShell title={t("network.manageTitle")}>
      <FresnicaCard padding={12} gap={4}>
        <Text style={{ fontSize: 12, lineHeight: 18, color: appTheme().colors.textSecondary }}>
          {t("network.sharedNotice")}
        </Text>
      </FresnicaCard>

      <If when={addNet() === null && errMsg()}>
        <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{errMsg()}</Text>
      </If>

      <Each of={visibleNets()} key={(n) => n}>
        {(net) => (
          <View style={{ gap: 8 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 2,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor:
                      net() === "mainnet" ? appTheme().colors.actionPrimary : appTheme().colors.warning,
                  }}
                />
                <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                  {net() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                </Text>
                <If when={network() === net()}>
                  <StatusPill label={t("network.current")} tone="primary" />
                </If>
              </View>
              <IconButton
                icon="plus"
                accessibilityLabel={t("network.addServer")}
                onPress={() => {
                  errMsg.set(null);
                  addedReady.set(null);
                  endpointInput.set("");
                  addNet.set(net());
                }}
              />
            </View>

            <GroupedCard>
              <Each of={nodesFor(net())} key={(ep) => `${net()}:${ep}`}>
                {(ep) => (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderBottomColor: appTheme().colors.separatorSubtle,
                      backgroundColor:
                        network() === net() && activeFor(net()) === ep()
                          ? appTheme().colors.actionPrimarySubtle
                          : appTheme().colors.surface,
                    }}
                  >
                    <Button
                      accessibilityLabel={ep()}
                      disabled={busy()}
                      onPress={() => {
                        if (!(network() === net() && activeFor(net()) === ep())) {
                          switchTarget.set({ net: net(), endpoint: ep() });
                        }
                      }}
                      style={{ flex: 1, gap: 3 }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: network() === net() && activeFor(net()) === ep() ? "700" : "500",
                          color: appTheme().colors.textPrimary,
                        }}
                      >
                        {ep()}
                      </Text>
                      <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                        {[
                          ep() === defaultFor(net()) ? t("network.defaultNode") : t("network.customNode"),
                          network() === net() && activeFor(net()) === ep() ? t("network.active") : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                      <If when={healthLabel(net(), ep())}>
                        {(hl) => (
                          <Text
                            style={{
                              fontSize: 11,
                              color:
                                nodeProbeResults()[nodeProbeKey(net(), ep())]?.status === "reachable"
                                  ? appTheme().colors.positive
                                  : appTheme().colors.negative,
                            }}
                          >
                            {hl()}
                          </Text>
                        )}
                      </If>
                    </Button>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <IconButton
                        icon="refreshCw"
                        size={16}
                        accessibilityLabel={`Test ${ep()}`}
                        onPress={() => void handleProbe(net(), ep())}
                      />
                      <If when={ep() !== defaultFor(net())}>
                        <IconButton
                          icon="trash2"
                          size={16}
                          color={appTheme().colors.negative}
                          accessibilityLabel={`Remove ${ep()}`}
                          onPress={() => removeTarget.set({ net: net(), endpoint: ep() })}
                        />
                      </If>
                    </View>
                  </View>
                )}
              </Each>
            </GroupedCard>
          </View>
        )}
      </Each>

      <BottomSheet
        open={addNet() !== null}
        title={t("network.addServer")}
        onClose={() => {
          addNet.set(null);
          addedReady.set(null);
          errMsg.set(null);
        }}
      >
        <If
          when={addedReady()}
          else={
            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {addNet() === "testnet" ? t("network.testnetFull") : t("network.mainnetFull")}
              </Text>
              <FieldInput
                label="Horizon HTTPS URL"
                placeholder="https://horizon.example.org"
                value={endpointInput()}
                onChange={(v) => endpointInput.set(v)}
              />
              <If when={errMsg()}>
                {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
              </If>
              <FresnicaButton
                label={busy() ? "Verifying..." : t("network.verifyAndAdd")}
                disabled={busy() || !endpointInput().trim()}
                onPress={() => void handleAdd()}
              />
            </View>
          }
        >
          {(ready) => (
            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 14, color: appTheme().colors.textPrimary }}>
                {`Verified and added ${ready().endpoint}`}
              </Text>
              <FresnicaButton
                label={t("network.switchNow")}
                onPress={() => {
                  const r = ready();
                  addNet.set(null);
                  addedReady.set(null);
                  void selectHorizonNode(r.net, r.endpoint);
                }}
              />
              <FresnicaButton
                label={t("common.done")}
                variant="secondary"
                onPress={() => {
                  addNet.set(null);
                  addedReady.set(null);
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>

      <BottomSheet
        open={switchTarget() !== null}
        title={t("network.switchConfirm")}
        onClose={() => switchTarget.set(null)}
      >
        <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
          {switchTarget() ? `${switchTarget()!.net.toUpperCase()} · ${switchTarget()!.endpoint}` : ""}
        </Text>
        <FresnicaButton
          label={t("network.switchNow")}
          onPress={() => {
            const target = switchTarget();
            switchTarget.set(null);
            if (target) void selectHorizonNode(target.net, target.endpoint);
          }}
        />
      </BottomSheet>

      <BottomSheet
        open={removeTarget() !== null}
        title={t("network.removeConfirm")}
        onClose={() => removeTarget.set(null)}
      >
        <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
          {removeTarget()?.endpoint ?? ""}
        </Text>
        <FresnicaButton
          label={t("common.delete")}
          variant="danger"
          onPress={() => {
            const target = removeTarget();
            removeTarget.set(null);
            if (target) {
              try {
                removeHorizonNode(target.net, target.endpoint);
              } catch (err) {
                errMsg.set(mapNetworkNodeError(err));
              }
            }
          }}
        />
      </BottomSheet>
    </SettingsPageShell>
  );
}

export function AdvancedSettingsPage() {
  const rpcInput = signal(networkConfig()?.rpcUrl ?? "");
  const logsOpen = signal(false);
  const devMsg = signal<string | null>(null);

  return (
    <SettingsPageShell title={t("settings.advanced")}>
      <GroupedCard>
        <ListRow
          appearance="settings"
          title={t("account.network")}
          value={network() === "mainnet" ? t("network.mainnet") : t("network.testnet")}
          subtitle={t("settings.networkSubtitle")}
          navigation={true}
          last={true}
          onPress={() => settingsStack.push("network-settings")}
        />
      </GroupedCard>

      <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
        {t("settings.releaseInfo")}
      </Text>
      <GroupedCard>
        <ListRow
          appearance="settings"
          title={t("settings.appVersion")}
          value="0.18.0"
          last={true}
        />
      </GroupedCard>

      <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
        {t("settings.debug")}
      </Text>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.developerMode")}
          checked={developerMode()}
          onChange={(v) => void setDeveloperMode(v)}
        />
        <ListRow
          appearance="settings"
          title={t("settings.currentSession")}
          value={sessionId}
        />
        <ListRow
          appearance="settings"
          title={t("settings.sessionLogs")}
          value={`${sessionLogs().length}`}
          navigation={true}
          last={true}
          onPress={() => logsOpen.set(true)}
        />
      </GroupedCard>

      <If when={developerMode()}>
        <FresnicaCard gap={10}>
          <SectionTitle title="Custom Soroban RPC" />
          <FieldInput
            label="Soroban RPC URL"
            placeholder="https://soroban-testnet.stellar.org"
            value={rpcInput()}
            onChange={(v) => rpcInput.set(v)}
          />
          <FresnicaButton
            label="Save RPC override"
            variant="secondary"
            onPress={() => {
              try {
                const cfg = setCustomEndpoints(networkConfig()?.customHorizonUrl ?? "", rpcInput());
                devMsg.set(`Saved RPC override for ${cfg.network}`);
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
  const timeoutSheetOpen = signal(false);
  const timeoutLabel = (sec: number) => {
    if (sec === 0) return "Immediately";
    if (sec === 60) return "1 minute";
    if (sec === 300) return "5 minutes";
    return "30 seconds";
  };

  return (
    <SettingsPageShell title={t("settings.security")}>
      <Text style={{ fontSize: 13, lineHeight: 19, color: appTheme().colors.textSecondary }}>
        {t("settings.securityHint")}
      </Text>
      <GroupedCard>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 14,
            borderBottomWidth: 1,
            borderBottomColor: appTheme().colors.separatorSubtle,
            backgroundColor: appTheme().colors.surface,
          }}
        >
          <SettingsIconTile name="fingerprint" />
          <View style={{ flex: 1 }}>
            <AppSwitchRow
              title={t("settings.appLock")}
              subtitle="Automatically prompt when launching or resuming."
              checked={appLockEnabled()}
              last={true}
              onChange={(checked) => void setAppLockEnabled(checked)}
            />
          </View>
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 14,
            borderBottomWidth: 1,
            borderBottomColor: appTheme().colors.separatorSubtle,
            backgroundColor: appTheme().colors.surface,
          }}
        >
          <SettingsIconTile name="fingerprint" />
          <View style={{ flex: 1 }}>
            <AppSwitchRow
              title={t("settings.bioTxSigning")}
              subtitle="For supported transfers, swaps, orders and dApp transactions."
              checked={biometricTxSigningEnabled()}
              last={true}
              onChange={(checked) => void setBiometricTxSigningEnabled(checked)}
            />
          </View>
        </View>
        <ListRow
          appearance="settings"
          leading={<SettingsIconTile name="clock" />}
          title={t("settings.lockAfter")}
          last={true}
          trailing={
            <SelectPill
              label={timeoutLabel(autoLockTimeoutSec())}
              accessibilityLabel={`Auto lock ${timeoutLabel(autoLockTimeoutSec())}`}
              onPress={() => timeoutSheetOpen.set(true)}
            />
          }
        />
      </GroupedCard>
      <GroupedCard>
        <ListRow
          appearance="settings"
          leading={<SettingsIconTile name="lock" />}
          title={t("settings.lockNow")}
          navigation={true}
          last={true}
          onPress={lockAppNow}
        />
      </GroupedCard>

      <BottomSheet
        open={timeoutSheetOpen()}
        title={t("settings.lockAfter")}
        onClose={() => timeoutSheetOpen.set(false)}
      >
        <GroupedCard>
          <Each of={[0, 30, 60, 300]} key={(s) => String(s)}>
            {(sec) => (
              <ListRow
                title={timeoutLabel(sec())}
                selected={autoLockTimeoutSec() === sec()}
                last={sec() === 300}
                trailing={
                  <If when={autoLockTimeoutSec() === sec()}>
                    <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
                  </If>
                }
                onPress={() => {
                  void setAutoLockTimeoutSec(sec());
                  timeoutSheetOpen.set(false);
                }}
              />
            )}
          </Each>
        </GroupedCard>
      </BottomSheet>
    </SettingsPageShell>
  );
}

export function PrivacySettingsPage() {
  return (
    <SettingsPageShell title={t("settings.privacy")}>
      <GroupedCard>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 14,
            borderBottomWidth: 1,
            borderBottomColor: appTheme().colors.separatorSubtle,
            backgroundColor: appTheme().colors.surface,
          }}
        >
          <SettingsIconTile name="eyeOff" />
          <View style={{ flex: 1 }}>
            <AppSwitchRow
              title={t("settings.discreet")}
              subtitle="Mask balances and fiat valuations across wallet surfaces"
              checked={discreetMode()}
              last={true}
              onChange={(checked) => void setDiscreet(checked)}
            />
          </View>
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 14,
            backgroundColor: appTheme().colors.surface,
          }}
        >
          <SettingsIconTile name="globe" />
          <View style={{ flex: 1 }}>
            <AppSwitchRow
              title={t("settings.remoteDappIcons")}
              subtitle={t("settings.remoteDappIconsDesc")}
              checked={remoteDappIconsEnabled()}
              last={true}
              onChange={(checked) => void setRemoteDappIconsEnabled(checked)}
            />
          </View>
        </View>
      </GroupedCard>
      <GroupedCard>
        <If
          when={privacyShieldCaps().screenCaptureSupported}
          else={
            <ListRow
              appearance="settings"
              leading={<SettingsIconTile name="shieldCheck" />}
              title={t("privacy.screenCapture")}
              subtitle={t("privacy.screenCaptureUnsupported", { platform: privacyShieldCaps().platform })}
              value="Partial"
            />
          }
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 14 }}>
            <SettingsIconTile name="shieldCheck" />
            <View style={{ flex: 1 }}>
              <AppSwitchRow
                title={t("privacy.screenCapture")}
                subtitle={screenCaptureProtectionEnabled() ? t("privacy.screenCaptureOn") : t("privacy.screenCaptureOff")}
                checked={screenCaptureProtectionEnabled()}
                onChange={(checked) => void setScreenCaptureProtection(checked)}
              />
            </View>
          </View>
        </If>
        <ListRow
          appearance="settings"
          leading={<SettingsIconTile name="keyRound" />}
          title={t("privacy.sensitiveClipboard")}
          subtitle={
            privacyShieldCaps().sensitiveClipboardSupported
              ? t("privacy.sensitiveClipboardOn")
              : t("privacy.sensitiveClipboardUnsupported", { platform: privacyShieldCaps().platform })
          }
          value={privacyShieldCaps().sensitiveClipboardSupported ? "Active" : "N/A"}
          last={true}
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
        <ListRow appearance="settings" title="Version" value="0.18.0" />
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
