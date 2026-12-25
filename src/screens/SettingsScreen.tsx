import { AppPassphraseFields, LegacyPassphraseFields, createAppPassphraseFields, createLegacyPassphraseFields } from "../ui/AppPassphraseFields";
import { WALLET_CONNECT_ENABLED } from "../core/walletConnectPolicy";
import { disconnectWcSession, loadWcSessions, pairWalletConnectUri, wcConnecting, wcRelayState, wcSessions } from "../state/walletConnect";
import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { cleanup, effect, lifecycle } from "nsh";
import { supportsActivityFexShortcut } from "../core/ref/generalPreferences";
import { Button } from "nsh/base";
import { Share } from "nsh-extra";
import { locale, t, tFmt, tAccountCount } from "../i18n";
import { clearSessionLogs, exportSessionLogsText, sessionId, sessionLogs } from "../state/logger";
import { globalScannerOpen, inspectedWalletName, settingsStack } from "../state/navigation";
import { showWalletConnectApprovalRoute } from "../state/deepLink";
import {
  accentTheme,
  activityFexShortcut,
  avatarConsentAccepted,
  externalAccountAvatarsEnabled,
  externalTokenImagesEnabled,
  privacyShieldCaps,
  reprotectWalletPasscode,
  migrateLegacyAppPassphrase,
  protectionErrorText,
  screenCaptureProtectionEnabled,
  selectedWallet,
  setActivityFexShortcut,
  setExternalAccountAvatarsEnabled,
  setExternalTokenImagesEnabled,
  setScreenCaptureProtection,
  setThemeModePref,
  themeModePref,
  addContact,
  addHorizonNode,
  appLockEnabled,
  appTheme,
  autoLockTimeoutSec,
  biometricAppUnlockEnabled,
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
  moveWallet,
  setAccentTheme,
  setAppLockEnabled,
  setAutoLockTimeoutSec,
  setBiometricAppUnlockEnabled,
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
import { contactMemoType, memoLabel } from "../ui/SendAccountPicker";
import type { NetworkId, PaymentMemoType } from "../types";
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
  const sorting = signal(false);
  const sortError = signal(false);
  const move = (w: import("../types").WalletSummary, direction: -1 | 1) => {
    sortError.set(false);
    try { moveWallet(w.name, w.address, direction); } catch { sortError.set(true); }
  };
  const inspect = (w: import("../types").WalletSummary) => {
    inspectedWalletName.set({ name: w.name, address: w.address, network: w.network });
    settingsStack.push("account-details");
  };
  return (
    <SettingsPageShell
      title={t("settings.accounts")}
      trailing={
        <View style={{ flexDirection: "row", gap: 8 }}>
        <IconButton icon="arrowDownUp" accessibilityLabel={t(sorting() ? "accounts.sort.done" : "accounts.sort.open")} onPress={() => { sorting.set(!sorting()); sortError.set(false); }} />
        <IconButton
          icon="plus"
          accessibilityLabel={t("home.addWallet")}
          onPress={() => settingsStack.push("add-account")}
        />
        </View>
      }
    >
      <If
        when={wallets().length > 0}
        else={<StateView icon="wallet" title={t("settings.noAccountsTitle")} message={t("settings.noAccountsMsg")} />}
      >
        <View style={{ gap: 14 }}>
          <If when={sorting() ? wallets().length > 0 : visibleWallets().length > 0}>
            <GroupedCard>
              <Each of={sorting() ? wallets() : visibleWallets()} key={(w) => JSON.stringify([w.name,w.address])}>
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
                        if (!sorting()) inspect(w());
                      }}
                      style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12 }}
                    >
                      <AccountAvatar address={w().address} size={42} />
                      <View style={{ flex: 1, gap: 3 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                            {walletDisplayName(w())}
                          </Text>
                          <If when={w().hidden}><StatusPill label={t("account.hidden")} tone="neutral" /></If>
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
                    <If when={sorting()} else={<CopyAddressButton address={w().address} label={`Copy ${walletDisplayName(w())}`} />}>
                      <IconButton icon="chevronUp" accessibilityLabel={t("accounts.sort.moveUp")}
                        disabled={wallets()[0]?.name === w().name} onPress={() => move(w(), -1)} />
                      <IconButton icon="chevronDown" accessibilityLabel={t("accounts.sort.moveDown")}
                        disabled={wallets()[wallets().length-1]?.name === w().name} onPress={() => move(w(), 1)} />
                    </If>
                  </View>
                )}
              </Each>
            </GroupedCard>
          </If>

          <If when={sortError()}><Text style={{ color: appTheme().colors.textPrimary }}>{t("accounts.sort.error")}</Text></If>
          <If when={!sorting() && hiddenWallets().length > 0}>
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
                          inspect(w());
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
  const cMemoType = signal<PaymentMemoType>("none");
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
            cMemoType.set("none");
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
              {contacts().length === 0 ? t("settings.noContacts") : t("settings.noMatchingContacts")}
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
                subtitle={`${shortAddress(c().address)}${c().memo ? ` · ${memoLabel(contactMemoType(c()), c().memo!)}` : ""}`}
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
                        cMemoType.set(contactMemoType(c()));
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
        <FieldInput label={t("settings.contactName")} placeholder="Alice" value={cName()} onChange={(v) => cName.set(v)} />
        <FieldInput label={t("settings.contactAddress")} placeholder="G..." value={cAddr()} onChange={(v) => cAddr.set(v)} />
        <Text style={{ color: appTheme().colors.textSecondary }}>{t("settings.contactMemo")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Each of={["none", "text", "id", "hash", "return"] as PaymentMemoType[]} key={kind => kind}>
            {(kind) => <SelectableChip label={tFmt(`send.memo.type.${kind()}`)} selected={cMemoType() === kind()} onPress={() => {
              if (kind() !== cMemoType()) { cMemoType.set(kind()); cMemo.set(""); }
            }} />}
          </Each>
        </View>
        <If when={cMemoType() !== "none"}>
          <FieldInput label={tFmt(`send.memo.input.${cMemoType()}`)} placeholder={tFmt(`send.memo.placeholder.${cMemoType()}`)} value={cMemo()} onChange={(v) => cMemo.set(v)} />
        </If>
        <FresnicaButton
          label={t("settings.saveContact")}
          onPress={() => {
            const old = editingName();
            const ok = old
              ? updateContact(old, cName(), cAddr(), cMemo(), cMemoType())
              : addContact(cName(), cAddr(), cMemo(), cMemoType());
            if (ok) {
              editingName.set(null);
              cName.set("");
              cAddr.set("");
              cMemo.set("");
              cMemoType.set("none");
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
    if (!q) return xlmQuoteBusy() ? t("settings.quoteUpdating") : t("common.unavailable");
    return `1 XLM ≈ ${formatUnitRate(q.rate, fiatCurrency())}`;
  });

  const quoteSubtext = computed(() => {
    const q = freshXlmQuote();
    if (q) return t("settings.quoteLive", { source: q.source });
    if (xlmQuoteError()) return xlmQuoteError()!;
    return t("settings.quoteTapRefresh");
  });

  const themeLabel = () => {
    const p = themeModePref();
    if (p === "system") return t("settings.themeSystem");
    if (p === "dark") return t("settings.themeDark");
    return t("settings.themeLight");
  };

  return (
    <SettingsPageShell title={t("settings.general")}>
      {/* Group 1: Theme, Language, Display currency & Quote */}
      <GroupedCard>
        <ListRow
          appearance="settings"
          title={t("settings.theme")}
          value={themeLabel()}
          navigation={true}
          onPress={() => themeSheetOpen.set(true)}
        />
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
          accessibilityLabel={t("settings.refreshQuote")}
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
          last={!supportsActivityFexShortcut(locale())}
          onChange={(v) => void setShowReserveValue(v)}
        />
        <If when={supportsActivityFexShortcut(locale())}>
          <AppSwitchRow
            title={t("settings.activityFexShortcut")}
            checked={activityFexShortcut() ?? true}
            last={true}
            onChange={(checked) => void setActivityFexShortcut(checked)}
          />
        </If>
      </GroupedCard>

      <BottomSheet open={themeSheetOpen()} title={t("settings.theme")} onClose={() => themeSheetOpen.set(false)}>
        <GroupedCard>
          <ListRow
            title={t("settings.themeSystem")}
            selected={themeModePref() === "system"}
            trailing={<If when={themeModePref() === "system"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setThemeModePref("system"); themeSheetOpen.set(false); }}
          />
          <ListRow
            title={t("settings.themeLight")}
            selected={themeModePref() === "light"}
            trailing={<If when={themeModePref() === "light"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setThemeModePref("light"); themeSheetOpen.set(false); }}
          />
          <ListRow
            title={t("settings.themeDark")}
            selected={themeModePref() === "dark"}
            last={true}
            trailing={<If when={themeModePref() === "dark"}><AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} /></If>}
            onPress={() => { void setThemeModePref("dark"); themeSheetOpen.set(false); }}
          />
        </GroupedCard>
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
                label={t("settings.horizonUrlLabel")}
                placeholder="https://horizon.example.org"
                value={endpointInput()}
                onChange={(v) => endpointInput.set(v)}
              />
              <If when={errMsg()}>
                {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
              </If>
              <FresnicaButton
                label={busy() ? t("settings.verifying") : t("network.verifyAndAdd")}
                disabled={busy() || !endpointInput().trim()}
                onPress={() => void handleAdd()}
              />
            </View>
          }
        >
          {(ready) => (
            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 14, color: appTheme().colors.textPrimary }}>
                {t("settings.verifiedAdded", { endpoint: ready().endpoint })}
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
          value="0.20.0"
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
          <SectionTitle title={t("settings.customRpcTitle")} />
          <FieldInput
            label={t("settings.customRpcUrl")}
            placeholder="https://soroban-testnet.stellar.org"
            value={rpcInput()}
            onChange={(v) => rpcInput.set(v)}
          />
          <FresnicaButton
            label={t("settings.saveRpc")}
            variant="secondary"
            onPress={() => {
              try {
                const cfg = setCustomEndpoints(networkConfig()?.customHorizonUrl ?? "", rpcInput());
                devMsg.set(t("settings.savedRpc", { net: cfg.network }));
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

      <BottomSheet open={logsOpen()} title={t("settings.sessionLogs")} onClose={() => logsOpen.set(false)}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <FresnicaButton
            label={t("common.copy")}
            variant="secondary"
            compact={true}
            icon="copy"
            onPress={() => {
              void Clipboard.writeText(exportSessionLogsText());
              statusBanner.set(t("settings.copiedLogs"));
            }}
          />
          <FresnicaButton
            label={t("common.share")}
            variant="secondary"
            compact={true}
            icon="share2"
            onPress={() => {
              void Share.show({ title: t("settings.logsShareTitle"), text: exportSessionLogsText() }).catch(() => {
                void Clipboard.writeText(exportSessionLogsText());
                statusBanner.set(t("settings.copiedLogsFallback"));
              });
            }}
          />
          <FresnicaButton label={t("common.clear")} variant="danger" compact={true} onPress={clearSessionLogs} />
        </View>
        <If
          when={sessionLogs().length > 0}
          else={<Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>{t("settings.noLogs")}</Text>}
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
  const captureConfirmOpen = signal(false);
  const reprotectOpen = signal(false);
  const curPasscode = signal("");
  const newProtection = createAppPassphraseFields();
  const legacy = createLegacyPassphraseFields();
  const legacyMode = signal(false);
  const rotationBusy = signal(false);
  const protectedWallets = () => wallets().filter(w => w.protected);
  const clearRotation = () => { curPasscode.set(""); newProtection.reset(); legacy.reset(); legacyMode.set(false); };
  cleanup(clearRotation);
  effect(() => {
    if (lifecycle() === "background") queueMicrotask(() => {
      if (lifecycle() === "background") { clearRotation(); reprotectOpen.set(false); }
    });
  });
  const secErr = signal<string | null>(null);
  const timeoutLabel = (sec: number) => {
    if (sec === 0) return t("security.settings.timeout0");
    if (sec === 60) return t("security.settings.timeout60000");
    if (sec === 300) return t("security.settings.timeout300000");
    return t("security.settings.timeout30000");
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
              subtitle={t("settings.autoPromptLock")}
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
              title={t("security.settings.biometric")}
              checked={biometricAppUnlockEnabled()}
              last={true}
              onChange={(checked) => void setBiometricAppUnlockEnabled(checked)}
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
              subtitle={t("settings.bioTxSubtitle")}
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
              accessibilityLabel={t("settings.autoLockA11y", { value: timeoutLabel(autoLockTimeoutSec()) })}
              onPress={() => timeoutSheetOpen.set(true)}
            />
          }
        />
      </GroupedCard>
      <GroupedCard>
        <If when={privacyShieldCaps().screenCaptureSupported}>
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
            <SettingsIconTile name="shieldCheck" />
            <View style={{ flex: 1 }}>
              <AppSwitchRow
                title={t("privacy.screenCapture")}
                subtitle={!developerMode() || screenCaptureProtectionEnabled() ? t("privacy.screenCaptureOn") : t("privacy.screenCaptureOff")}
                checked={!developerMode() || screenCaptureProtectionEnabled()}
                last={true}
                onChange={(checked) => {
                  if (!developerMode()) return;
                  if (checked) {
                    void setScreenCaptureProtection(true);
                  } else {
                    captureConfirmOpen.set(true);
                  }
                }}
              />
            </View>
          </View>
        </If>
        <If when={protectedWallets().length > 0}>
          <ListRow
            appearance="settings"
            leading={<SettingsIconTile name="keyRound" />}
            title={t("settings.changePassphrase")}
            navigation={true}
            onPress={() => {
              secErr.set(null);
              reprotectOpen.set(true);
            }}
          />
        </If>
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
        open={captureConfirmOpen()}
        title={t("settings.captureDisableTitle")}
        onClose={() => captureConfirmOpen.set(false)}
      >
        <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
          {t("settings.captureDisableBody")}
        </Text>
        <FresnicaButton
          label={t("settings.captureDisableConfirm")}
          variant="danger"
          onPress={() => {
            captureConfirmOpen.set(false);
            void setScreenCaptureProtection(false);
          }}
        />
        <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={() => captureConfirmOpen.set(false)} />
      </BottomSheet>

      <BottomSheet
        sensitive={true}
        open={reprotectOpen()}
        title={t("settings.changePassphrase")}
        onClose={() => {
          if (rotationBusy()) return;
          clearRotation();
          reprotectOpen.set(false);
        }}
      >
        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("recovery.changeNote")}</Text>
        <If when={!legacyMode()}>
          <FieldInput label={t("account.currentPasscode")} placeholder="••••••" value={curPasscode()} masked={true} onChange={(v) => curPasscode.set(v)} />
        </If>
        <If when={legacyMode()}>
          <LegacyPassphraseFields fields={legacy} wallets={protectedWallets()} />
        </If>
        <AppPassphraseFields fields={newProtection} existing={false} />
        <If when={protectedWallets().length > 1 && !rotationBusy()}>
          <FresnicaButton label={t(legacyMode() ? "common.cancel" : "security.legacyPassphrases")} variant="secondary" onPress={() => {
            curPasscode.set(""); legacy.reset(); legacyMode.set(!legacyMode());
          }} />
        </If>
        <If when={secErr()}>{(e) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{e()}</Text>}</If>
        <FresnicaButton
          label={t("common.save")}
          disabled={rotationBusy() || !newProtection.ready(false) || (legacyMode()
            ? !legacy.ready(protectedWallets().map(w => w.name)) : !curPasscode())}
          onPress={async () => {
            if (rotationBusy() || !newProtection.ready(false)) return;
            secErr.set(null);
            rotationBusy.set(true);
            try {
              const next = newProtection.value(), confirm = newProtection.confirmation(), risk = newProtection.shortRiskAccepted();
              const ok = legacyMode()
                ? await migrateLegacyAppPassphrase(legacy.entries(protectedWallets().map(w => w.name)), next, confirm, risk)
                : await reprotectWalletPasscode(curPasscode(), next, confirm, risk);
              if (ok) { clearRotation(); reprotectOpen.set(false); }
            } catch (err) {
              secErr.set(protectionErrorText(err));
            } finally { rotationBusy.set(false); }
          }}
        />
      </BottomSheet>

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
  const avatarPromptOpen = signal(false);
  return (
    <SettingsPageShell title={t("settings.privacy")}>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.privacyTokenImages")}
          subtitle={t("settings.privacyTokenImagesNote")}
          checked={externalTokenImagesEnabled()}
          last={true}
          onChange={(checked) => void setExternalTokenImagesEnabled(checked)}
        />
      </GroupedCard>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.privacyAccountAvatars")}
          subtitle={t("settings.privacyAccountAvatarsNote")}
          checked={externalAccountAvatarsEnabled()}
          last={true}
          onChange={(checked) => {
            if (checked && !avatarConsentAccepted()) {
              avatarPromptOpen.set(true);
            } else {
              void setExternalAccountAvatarsEnabled(checked);
            }
          }}
        />
      </GroupedCard>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.privacyDappLogos")}
          subtitle={t("settings.privacyDappLogosNote")}
          checked={remoteDappIconsEnabled()}
          last={true}
          onChange={(checked) => void setRemoteDappIconsEnabled(checked)}
        />
      </GroupedCard>
      <GroupedCard>
        <AppSwitchRow
          title={t("settings.discreet")}
          subtitle={t("settings.discreetSubtitle")}
          checked={discreetMode()}
          last={true}
          onChange={(checked) => void setDiscreet(checked)}
        />
      </GroupedCard>

      <BottomSheet
        open={avatarPromptOpen()}
        title={t("settings.privacyAvatarConsentTitle")}
        onClose={() => avatarPromptOpen.set(false)}
      >
        <Text style={{ fontSize: 13, lineHeight: 19, color: appTheme().colors.textSecondary }}>
          {t("settings.privacyAvatarConsentBody")}
        </Text>
        <FresnicaButton
          label={t("settings.privacyAvatarAccept")}
          onPress={() => {
            avatarPromptOpen.set(false);
            void setExternalAccountAvatarsEnabled(true, true);
          }}
        />
        <FresnicaButton
          label={t("common.cancel")}
          variant="secondary"
          onPress={() => avatarPromptOpen.set(false)}
        />
      </BottomSheet>
    </SettingsPageShell>
  );
}

export function ConnectedDappsPage() {
  if (WALLET_CONNECT_ENABLED) loadWcSessions();
  const wcUri = signal("");
  const wcErr = signal<string | null>(null);
  return (
    <SettingsPageShell title={t("settings.connectedDapps")}>
      <If when={WALLET_CONNECT_ENABLED}>
        <SectionTitle title={t("wc.title")} />
        <FresnicaCard gap={10}>
          <FieldInput
            label={t("wc.pairUriLabel")}
            placeholder={t("wc.pairPlaceholder")}
            value={wcUri()}
            onChange={(v) => { wcUri.set(v); if (wcErr()) wcErr.set(null); }}
          />
          <If when={wcErr()}>{(e) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{e()}</Text>}</If>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <FresnicaButton
                label={wcConnecting() ? t("wc.pairing") : t("wc.pairAction")}
                disabled={wcConnecting() || !wcUri().trim()}
                onPress={() => {
                  void pairWalletConnectUri(wcUri())
                    .then(() => {
                      wcUri.set("");
                      showWalletConnectApprovalRoute();
                    })
                    .catch((error: unknown) => wcErr.set(error instanceof Error ? error.message : t("wc.relayError")));
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FresnicaButton
                label={t("wc.pairScanQr")}
                variant="secondary"
                icon="scanLine"
                onPress={() => globalScannerOpen.set(true)}
              />
            </View>
          </View>
        </FresnicaCard>
        <SectionTitle title={t("wc.sessionsTitle")} />
        <If when={wcSessions().length > 0}>
          <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
            {t(({
              disconnected: "wc.relayDisconnected",
              connecting: "wc.relayConnecting",
              reconnecting: "wc.relayReconnecting",
              connected: "wc.relayConnected",
            } as const)[wcRelayState()])}
          </Text>
        </If>
        <If
          when={wcSessions().length > 0}
          else={<Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>{t("wc.emptySessions")}</Text>}
        >
          <GroupedCard>
            <Each of={wcSessions()} key={(s) => s.topic}>
              {(sess) => (
                <ListRow
                  title={sess().peerName}
                  subtitle={`${sess().peerUrl || sess().network} · ${shortAddress(sess().walletAddress)}`}
                  trailing={
                    <FresnicaButton
                      label={t("wc.disconnect")}
                      variant="danger"
                      compact={true}
                      onPress={() => disconnectWcSession(sess().topic)}
                    />
                  }
                />
              )}
            </Each>
          </GroupedCard>
        </If>
      </If>
      <If
        when={dappGrants().length > 0}
        else={<StateView icon="link2" title={t("dapps.emptyMyApps")} message={t("settings.approvedSitesHint")} />}
      >
        <GroupedCard>
          <Each of={dappGrants()} key={(g) => `${g.walletName}:${g.origin}`}>
            {(grant) => (
              <ListRow
                title={grant().origin}
                subtitle={grant().scopes.join(", ")}
                trailing={
                  <FresnicaButton
                    label={t("settings.revoke")}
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
          title={t("settings.reportIssue")}
          subtitle={t("settings.reportIssueSub")}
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
        <SectionTitle title={t("settings.selfCustodyTitle")} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: appTheme().colors.textSecondary }}>
          {t("settings.selfCustodyBody")}
        </Text>
      </FresnicaCard>
    </SettingsPageShell>
  );
}

export function AboutPage() {
  return (
    <SettingsPageShell title={t("settings.about")}>
      <GroupedCard>
        <ListRow appearance="settings" title={t("settings.version")} value="0.20.0" />
        <ListRow appearance="settings" title={t("settings.walletSdk")} value={`v${sdkVersion().sdkApiVersion}`} />
        <ListRow
          appearance="settings"
          title={t("settings.appearance")}
          value={`${themeMode() === "dark" ? t("settings.dark") : t("settings.light")} · ${t(`accent.${accentTheme()}`)}`}
        />
        <ListRow appearance="settings" title={t("settings.biometrics")} value={biometricsAvailable() ? t("common.available") : t("common.unavailable")} />
        <ListRow
          appearance="settings"
          title={t("settings.storage")}
          value={storagePersistent() ? t("settings.storagePersistent") : t("settings.storageIsolated")}
          last={true}
        />
      </GroupedCard>
    </SettingsPageShell>
  );
}
