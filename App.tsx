import { ErrorBoundary, Image, Scroll, Text, View, effect, lifecycle, mount, signal } from "nsh";
import { Button, NavPage, NavStack } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { routeGlobalScan } from "./src/core/globalScan";
import { flushQueuedDeepLinks, initDeepLinkListener } from "./src/state/deepLink";
import { loadWcSessions } from "./src/state/walletConnect";
import { Window } from "nsh/desktop";
import { FresnicaUiProvider, enUS, themes as uiThemes, zhCN, zhTW } from "fresnica-ui-nsh";
import { toUiNshTheme } from "./src/ui/toUiNshTheme";
import { locale, t } from "./src/i18n";
import { AccountDetailsScreen } from "./src/screens/AccountDetailsScreen";
import { ActivityScreen } from "./src/screens/ActivityScreen";
import { AssetDetailsScreen } from "./src/screens/AssetDetailsScreen";
import { OperationDetailsScreen } from "./src/screens/OperationDetailsScreen";
import { ClaimableScreen } from "./src/screens/ClaimableScreen";
import { DappBrowserScreen, DappDiscoverScreen } from "./src/screens/DappScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { ManageAssetsScreen } from "./src/screens/ManageAssetsScreen";
import { MarketsScreen } from "./src/screens/MarketsScreen";
import { OnboardingScreen } from "./src/screens/OnboardingScreen";
import { ReceiveScreen } from "./src/screens/ReceiveScreen";
import { SendScreen } from "./src/screens/SendScreen";
import {
  AboutPage,
  AccountsSettingsPage,
  AddressBookPage,
  AdvancedSettingsPage,
  ConnectedDappsPage,
  GeneralSettingsPage,
  NetworkSettingsPage,
  PrivacySettingsPage,
  SecuritySettingsPage,
  SettingsHomeScreen,
  SupportPage,
  TermsPage,
} from "./src/screens/SettingsScreen";
import { SwapScreen } from "./src/screens/SwapScreen";
import {
  actionsSheetOpen,
  activeTab,
  activityStack,
  dappsStack,
  globalScannerOpen,
  homeStack,
  isOnRootRoute,
  navigateToSend,
  openFexShortcut,
  networkSheetOpen,
  openDappInBrowser,
  openSettingsRoute,
  requestInitialScan,
  settingsStack,
  swapSelectSourceMode,
} from "./src/state/navigation";
import {
  accountPickerOpen,
  appLockEnabled,
  appLocked,
  appTheme,
  balanceLoading,
  balanceSnapshot,
  biometricsAvailable,
  bootstrapWallet,
  dappCatalog,
  dappIconCache,
  developerMode,
  discreetMode,
  ensureDappIcon,
  errorBanner,
  fetchDappCatalog,
  hiddenWallets,
  isWalletBackupDeferred,
  network,
  selectWallet,
  selectedWallet,
  setDiscreet,
  showFexTab,
  setNetwork,
  recordAppBackground,
  resumeAppFromBackground,
  shortAddress,
  statusBanner,
  themeMode,
  unlockAppWithBiometrics,
  unlockAppWithPasscode,
  visibleWallets,
  walletDisplayName,
  wallets,
} from "./src/state/wallet";
import { pairWalletConnectUri } from "./src/state/walletConnect";
import type { TabId } from "./src/types";
import { NetworkSwitchSheet } from "./src/ui/NetworkSwitchSheet";
import { QrScannerSheet } from "./src/ui/QrScannerSheet";
import { FRESNICA_ACTIONS_MARK_URI } from "./src/ui/brandAssets";
import {
  AccountAvatar,
  AppBrandMark,
  AppIcon,
  type AppIconName,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  IconButton,
  ListRow,
  StatusToast,
  hapticLight,
} from "./src/ui/components";

function PageScroll(props: { children: any; padding?: number }) {
  return (
    <Scroll style={{ flex: 1 }}>
      <View style={{ padding: props.padding ?? 16, paddingBottom: 28, gap: 14 }}>
        {props.children}
      </View>
    </Scroll>
  );
}

function ActionTile(props: {
  icon: AppIconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        flex: 1,
        minHeight: 52,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        backgroundColor: appTheme().colors.surface,
        paddingHorizontal: 10,
        paddingVertical: 10,
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <AppIcon name={props.icon} size={17} color={appTheme().colors.textPrimary} strokeWidth={1.9} />
      <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textPrimary }}>
        {props.label}
      </Text>
    </Button>
  );
}

function TabButton(props: {
  id: TabId;
  icon: AppIconName;
  label: string;
}) {
  const active = () => activeTab() === props.id;
  const fg = () => (active() ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary);
  return (
    <Button
      accessibilityLabel={props.label}
      onPress={() => {
        hapticLight();
        activeTab.set(props.id);
      }}
      style={{
        flex: 1,
        minHeight: 54,
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        paddingVertical: 4,
      }}
    >
      <AppIcon name={props.icon} size={21} color={fg()} strokeWidth={active() ? 2.1 : 1.75} />
      <Text
        style={{
          fontSize: 11,
          lineHeight: 13,
          fontWeight: active() ? "600" : "500",
          color: fg(),
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

function FresnicaApp() {
  void bootstrapWallet().then(() => {
    loadWcSessions();
    initDeepLinkListener();
  });
  const unlockInput = signal("");
  const unlockError = signal<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    const st = lifecycle();
    if (st === "background") {
      queueMicrotask(() => {
        unlockInput.set("");
        recordAppBackground();
      });
    } else if (st === "active") {
      queueMicrotask(() => resumeAppFromBackground());
    }
  });

  effect(() => {
    const msg = statusBanner();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (msg) {
      toastTimer = setTimeout(() => {
        if (statusBanner() === msg) statusBanner.set(null);
      }, 6000);
    }
  });

  effect(() => {
    try {
      return BackHandler.on("press", () => {
        if (activeTab() === "home" && homeStack.routes().length > 1) {
          homeStack.pop();
          return true;
        }
        if (activeTab() === "settings" && settingsStack.routes().length > 1) {
          settingsStack.pop();
          return true;
        }
        return false;
      });
    } catch {
      return undefined;
    }
  });

  const handleUnlock = () => {
    if (unlockAppWithPasscode(unlockInput())) {
      unlockInput.set("");
      unlockError.set(null);
      flushQueuedDeepLinks();
    } else {
      unlockInput.set("");
      unlockError.set(t("app.incorrectPasscode"));
    }
  };

  const uiTheme = () => toUiNshTheme(appTheme(), themeMode() === "dark" ? uiThemes.dark : uiThemes.light);
  const uiLocale = () => (locale() === "zh" ? zhCN : locale() === "zh-TW" ? zhTW : enUS);

  return (
    <FresnicaUiProvider theme={uiTheme()} locale={uiLocale()}>
    <ErrorBoundary
      fallback={(error, reset) => (
        <View
          style={{
            flex: 1,
            padding: 24,
            justifyContent: "center",
            gap: 12,
            backgroundColor: appTheme().colors.background,
          }}
        >
          <Text style={{ fontSize: 18, fontWeight: "700", color: appTheme().colors.negative }}>
            {t("app.unexpectedError")}
          </Text>
          <Text style={{ color: appTheme().colors.textSecondary }}>{String(error)}</Text>
          <FresnicaButton label={t("app.reload")} onPress={reset} />
        </View>
      )}
    >
      <If
        when={lifecycle() !== "active"}
        else={
          <If
            when={appLocked()}
            else={
              <View
                style={{
                  flex: 1,
                  backgroundColor: appTheme().colors.background,
                  paddingTop: "env(safe-area-inset-top)",
                  paddingRight: "env(safe-area-inset-right)",
                  paddingBottom: "env(safe-area-inset-bottom)",
                  paddingLeft: "env(safe-area-inset-left)",
                }}
              >
                <If when={errorBanner()}>
                  {(msg) => (
                    <View
                      style={{
                        backgroundColor: appTheme().colors.negativeMuted,
                        borderBottomColor: appTheme().colors.negative,
                        borderBottomWidth: 1,
                        paddingVertical: 8,
                        paddingHorizontal: 14,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12,
                          color: appTheme().colors.negative,
                          fontWeight: "600",
                        }}
                      >
                        {msg()}
                      </Text>
                      <IconButton
                        icon="x"
                        size={16}
                        color={appTheme().colors.negative}
                        accessibilityLabel={t("app.dismissError")}
                        onPress={() => errorBanner.set(null)}
                      />
                    </View>
                  )}
                </If>

                <View style={{ flex: 1 }}>
                  <If when={activeTab() === "home"}>
                    <NavStack
                      state={homeStack}
                      style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                    >
                      {(route) => (
                        <NavPage
                          headerVisible={false}
                          statusBar={{ foreground: themeMode() === "dark" ? "light" : "dark" }}
                          style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                        >
                          <If when={route === "home"}>
                            <HomeScreen />
                          </If>
                          <If when={route === "add-account"}>
                            <OnboardingScreen
                              onBack={() => homeStack.pop()}
                              onDone={() => homeStack.popToRoot()}
                            />
                          </If>
                          <If when={route === "send-form"}>
                            <SendScreen />
                          </If>
                          <If when={route === "swap"}>
                            <SwapScreen />
                          </If>
                          <If when={route === "request"}>
                            <ReceiveScreen />
                          </If>
                          <If when={route === "manage-assets"}>
                            <ManageAssetsScreen />
                          </If>
                          <If when={route === "markets"}>
                            <MarketsScreen />
                          </If>
                          <If when={route === "account-details"}>
                            <AccountDetailsScreen onBack={() => homeStack.pop()} />
                          </If>
                          <If when={route === "asset-details"}>
                            <AssetDetailsScreen />
                          </If>
                          <If when={route === "claimables"}>
                            <ClaimableScreen />
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>

                  <If when={activeTab() === "activity"}>
                    <NavStack
                      state={activityStack}
                      style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                    >
                      {(route) => (
                        <NavPage
                          headerVisible={false}
                          statusBar={{ foreground: themeMode() === "dark" ? "light" : "dark" }}
                          style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                        >
                          <If when={route === "activity"}>
                            <ActivityScreen />
                          </If>
                          <If when={route === "operation-details"}>
                            <OperationDetailsScreen />
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>

                  <If when={activeTab() === "dapps"}>
                    <NavStack
                      state={dappsStack}
                      style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                    >
                      {(route) => (
                        <NavPage
                          headerVisible={false}
                          statusBar={{ foreground: themeMode() === "dark" ? "light" : "dark" }}
                          style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                        >
                          <If when={route === "dapps"}>
                            <DappDiscoverScreen />
                          </If>
                          <If when={route === "dapp-browser"}>
                            <DappBrowserScreen />
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>

                  <If when={activeTab() === "settings"}>
                    <NavStack
                      state={settingsStack}
                      style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                    >
                      {(route) => (
                        <NavPage
                          headerVisible={false}
                          statusBar={{ foreground: themeMode() === "dark" ? "light" : "dark" }}
                          style={{ flex: 1, backgroundColor: appTheme().colors.background }}
                        >
                          <If when={route === "settings-home"}>
                            <SettingsHomeScreen />
                          </If>
                          <If when={route === "accounts-settings"}>
                            <AccountsSettingsPage />
                          </If>
                          <If when={route === "account-details"}>
                            <AccountDetailsScreen onBack={() => settingsStack.pop()} />
                          </If>
                          <If when={route === "add-account"}>
                            <OnboardingScreen
                              onBack={() => settingsStack.pop()}
                              onDone={() => settingsStack.popToRoot()}
                            />
                          </If>
                          <If when={route === "address-book"}>
                            <AddressBookPage />
                          </If>
                          <If when={route === "general-settings"}>
                            <GeneralSettingsPage />
                          </If>
                          <If when={route === "advanced-settings"}>
                            <AdvancedSettingsPage />
                          </If>
                          <If when={route === "network-settings"}>
                            <NetworkSettingsPage />
                          </If>
                          <If when={route === "security-settings"}>
                            <SecuritySettingsPage />
                          </If>
                          <If when={route === "privacy-settings"}>
                            <PrivacySettingsPage />
                          </If>
                          <If when={route === "connected-dapps"}>
                            <ConnectedDappsPage />
                          </If>
                          <If when={route === "support"}>
                            <SupportPage />
                          </If>
                          <If when={route === "terms"}>
                            <TermsPage />
                          </If>
                          <If when={route === "about"}>
                            <AboutPage />
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>
                </View>

                <If when={statusBanner()}>
                  {(msg) => (
                    <StatusToast message={msg()} onDismiss={() => statusBanner.set(null)} />
                  )}
                </If>

                <If when={isOnRootRoute(activeTab())}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      minHeight: 72,
                      paddingHorizontal: 6,
                      paddingTop: 6,
                      paddingBottom: 10,
                      borderTopColor: appTheme().colors.border,
                      borderTopWidth: 1,
                      backgroundColor: appTheme().colors.surface,
                      gap: 2,
                    }}
                  >
                    <TabButton id="home" icon="house" label={t("tab.home")} />
                    <If
                      when={showFexTab()}
                      else={<TabButton id="activity" icon="history" label={t("tab.activity")} />}
                    >
                      <Button
                        accessibilityLabel={t("nav.fex")}
                        onPress={() => {
                          hapticLight();
                          openFexShortcut();
                        }}
                        style={{
                          flex: 1,
                          minHeight: 54,
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 4,
                          paddingVertical: 4,
                        }}
                      >
                        <AppIcon name="arrowLeftRight" size={21} color={appTheme().colors.textSecondary} strokeWidth={1.75} />
                        <Text
                          style={{
                            fontSize: 11,
                            lineHeight: 13,
                            fontWeight: "500",
                            color: appTheme().colors.textSecondary,
                          }}
                        >
                          {t("nav.fex")}
                        </Text>
                      </Button>
                    </If>

                    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
                      <Button
                        accessibilityLabel={t("tab.actions")}
                        disabled={!selectedWallet()}
                        onPress={() => {
                          if (!selectedWallet()) return;
                          hapticLight();
                          actionsSheetOpen.set(true);
                          if (dappCatalog().length === 0) {
                            void fetchDappCatalog().then(() => {
                              for (const d of dappCatalog().slice(0, 4)) {
                                if (d.iconUrl) void ensureDappIcon(d.iconUrl);
                              }
                            });
                          }
                        }}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 14,
                          backgroundColor: "#101312",
                          borderWidth: themeMode() === "dark" ? 1 : 0,
                          borderColor: appTheme().colors.border,
                          opacity: selectedWallet() ? 1 : 0.45,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Image
                          src={FRESNICA_ACTIONS_MARK_URI}
                          style={{ width: 32, height: 32 }}
                        />
                      </Button>
                    </View>

                    <TabButton id="dapps" icon="navigationDapps" label={t("tab.dapps")} />
                    <TabButton id="settings" icon="navigationSettings" label={t("tab.settings")} />
                  </View>
                </If>

                <BottomSheet
                  open={actionsSheetOpen()}
                  title={t("actions.title")}
                  onClose={() => actionsSheetOpen.set(false)}
                >
                  {/* 1. Suggestions: horizontal featured dApps row (up to 4 unique entries) */}
                  <If when={dappCatalog().length > 0}>
                    <View style={{ gap: 10 }}>
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: "600",
                          color: appTheme().colors.textSecondary,
                        }}
                      >
                        {t("actions.suggestions")}
                      </Text>
                      <Scroll horizontal={true}>
                        <View style={{ flexDirection: "row", gap: 12 }}>
                          <Each of={dappCatalog().slice(0, 4)} key={(d) => d.id}>
                            {(entry) => (
                              <Button
                                accessibilityLabel={entry().name}
                                onPress={() => {
                                  hapticLight();
                                  actionsSheetOpen.set(false);
                                  openDappInBrowser(entry().url);
                                }}
                                style={{
                                  width: 72,
                                  alignItems: "center",
                                  gap: 6,
                                  paddingVertical: 4,
                                }}
                              >
                                <View
                                  style={{
                                    width: 48,
                                    height: 48,
                                    borderRadius: 12,
                                    backgroundColor: appTheme().colors.surfaceMuted,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    overflow: "hidden",
                                  }}
                                >
                                  <If
                                    when={entry().iconUrl && dappIconCache()[entry().iconUrl!]}
                                    else={<AppIcon name="globe" size={22} color={appTheme().colors.textSecondary} />}
                                  >
                                    <Image
                                      src={dappIconCache()[entry().iconUrl!]!}
                                      style={{ width: 48, height: 48, borderRadius: 12 }}
                                    />
                                  </If>
                                </View>
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: "600",
                                    color: appTheme().colors.textPrimary,
                                    textAlign: "center",
                                  }}
                                >
                                  {entry().name}
                                </Text>
                              </Button>
                            )}
                          </Each>
                        </View>
                      </Scroll>
                    </View>
                  </If>

                  {/* 2. Quick actions: strictly Swap (+ Activity iff FEX shortcut replaces Activity tab) */}
                  <View style={{ gap: 10 }}>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: "600",
                        color: appTheme().colors.textSecondary,
                      }}
                    >
                      {t("actions.quick")}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      {(() => {
                        const w = selectedWallet();
                        const canSwap = Boolean(w?.protected && balanceSnapshot()?.exists);
                        const reason = !canSwap
                          ? !w?.protected
                            ? t("actions.accountReadOnly")
                            : balanceLoading()
                              ? t("actions.accountChecking")
                              : t("actions.accountUnavailable")
                          : undefined;
                        return (
                          <Button
                            accessibilityLabel={reason ? `${t("home.swap")}, ${reason}` : t("home.swap")}
                            disabled={!canSwap}
                            onPress={() => {
                              hapticLight();
                              actionsSheetOpen.set(false);
                              swapSelectSourceMode.set(true);
                              activeTab.set("home");
                              homeStack.setRoutes(["home", "swap"]);
                            }}
                            style={{
                              flex: 1,
                              minHeight: 72,
                              borderRadius: 14,
                              paddingHorizontal: 14,
                              paddingVertical: 12,
                              backgroundColor: appTheme().colors.surfaceMuted,
                              opacity: canSwap ? 1 : 0.55,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 10,
                            }}
                          >
                            <AppIcon
                              name="arrowLeftRight"
                              size={21}
                              color={canSwap ? appTheme().colors.actionPrimary : appTheme().colors.textTertiary}
                            />
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text
                                style={{
                                  fontSize: 14,
                                  fontWeight: "700",
                                  color: canSwap ? appTheme().colors.textPrimary : appTheme().colors.textTertiary,
                                }}
                              >
                                {t("home.swap")}
                              </Text>
                              <If when={reason}>
                                {(r) => (
                                  <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                                    {r()}
                                  </Text>
                                )}
                              </If>
                            </View>
                          </Button>
                        );
                      })()}
                      <If when={showFexTab()}>
                        <Button
                          accessibilityLabel={t("tab.activity")}
                          onPress={() => {
                            hapticLight();
                            actionsSheetOpen.set(false);
                            activeTab.set("activity");
                          }}
                          style={{
                            flex: 1,
                            minHeight: 72,
                            borderRadius: 14,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            backgroundColor: appTheme().colors.surfaceMuted,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 10,
                          }}
                        >
                          <AppIcon name="history" size={21} color={appTheme().colors.actionPrimary} />
                          <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                            {t("tab.activity")}
                          </Text>
                        </Button>
                      </If>
                    </View>

                    {/* 3. Full-width Scan QR -> Request flow initial scan */}
                    <FresnicaButton
                      label={t("common.scanQr")}
                      variant="dark"
                      icon="scanLine"
                      onPress={() => {
                        actionsSheetOpen.set(false);
                        requestInitialScan.set(true);
                        activeTab.set("home");
                        homeStack.setRoutes(["home", "request"]);
                      }}
                    />
                  </View>
                </BottomSheet>

                <BottomSheet
                  open={accountPickerOpen()}
                  title={t("home.selectWallet")}
                  onClose={() => accountPickerOpen.set(false)}
                  headerTrailing={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                      <IconButton
                        icon={discreetMode() ? "eyeOff" : "eye"}
                        size={18}
                        color={discreetMode() ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary}
                        accessibilityLabel={discreetMode() ? t("account.showAddresses") : t("account.hideAddresses")}
                        onPress={() => void setDiscreet(!discreetMode())}
                      />
                      <IconButton
                        icon="plus"
                        size={18}
                        color={appTheme().colors.textPrimary}
                        accessibilityLabel={t("home.addWallet")}
                        onPress={() => {
                          accountPickerOpen.set(false);
                          activeTab.set("home");
                          homeStack.push("add-account");
                        }}
                      />
                    </View>
                  }
                >
                  <GroupedCard>
                    <Each of={visibleWallets()} key={(w) => w.name}>
                      {(w, idx) => (
                        <ListRow
                          title={
                            discreetMode()
                              ? `${walletDisplayName(w())}`
                              : walletDisplayName(w())
                          }
                          subtitle={
                            [
                              !w().protected ? t("common.readOnly") : null,
                              isWalletBackupDeferred(w().name) ? t("home.backupPendingTitle") : null,
                              !discreetMode() ? shortAddress(w().address) : null,
                            ]
                              .filter(Boolean)
                              .join(" · ") || undefined
                          }
                          leading={<AccountAvatar address={w().address} size={40} />}
                          selected={selectedWallet()?.name === w().name}
                          last={idx() === visibleWallets().length - 1}
                          trailing={
                            <If when={selectedWallet()?.name === w().name}>
                              <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} strokeWidth={2.4} />
                            </If>
                          }
                          onPress={() => {
                            selectWallet(w().name);
                            accountPickerOpen.set(false);
                          }}
                        />
                      )}
                    </Each>
                  </GroupedCard>
                </BottomSheet>

                <NetworkSwitchSheet />

                <QrScannerSheet
                  open={globalScannerOpen()}
                  title={t("common.scanQr")}
                  onClose={() => globalScannerOpen.set(false)}
                  onDecoded={(raw) => routeGlobalScan(raw, {
                    openSite: openDappInBrowser,
                    invalidSite: () => errorBanner.set(t("dapps.invalidHttpsUrl")),
                    pair: (uri) => {
                      void pairWalletConnectUri(uri);
                      openSettingsRoute("connected-dapps");
                    },
                    send: navigateToSend,
                  })}
                />
              </View>
            }
          >
            <View
              style={{
                flex: 1,
                backgroundColor: appTheme().colors.background,
                justifyContent: "center",
                padding: 24,
              }}
            >
              <FresnicaCard gap={14}>
                <View style={{ alignItems: "center", gap: 8 }}>
                  <AppBrandMark label={t("app.lockedMark")} />
                  <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                    {t("app.unlockPrompt")}
                  </Text>
                </View>
                <FieldInput
                  label={t("app.unlockPasscodeLabel")}
                  placeholder={t("app.unlockPasscodePlaceholder")}
                  value={unlockInput()}
                  masked={true}
                  onChange={(v) => unlockInput.set(v)}
                />
                <If when={unlockError()}>
                  {(err) => (
                    <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
                  )}
                </If>
                <FresnicaButton label={t("app.unlock")} onPress={handleUnlock} />
                <If when={biometricsAvailable()}>
                  <FresnicaButton
                    label={t("app.unlockBiometric")}
                    variant="secondary"
                    icon="fingerprint"
                    onPress={() => {
                      void unlockAppWithBiometrics().then((ok) => {
                        if (ok) { unlockInput.set(""); unlockError.set(null); flushQueuedDeepLinks(); }
                        else unlockError.set(t("app.biometricFailed"));
                      });
                    }}
                  />
                </If>
              </FresnicaCard>
            </View>
          </If>
        }
      >
        <View
          style={{
            flex: 1,
            backgroundColor: appTheme().colors.background,
            justifyContent: "center",
            alignItems: "center",
            padding: 24,
            gap: 12,
          }}
        >
          <AppBrandMark label="Fresnica" />
          <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
            {t("app.privacyHidden")}
          </Text>
        </View>
      </If>
    </ErrorBoundary>
    </FresnicaUiProvider>
  );
}

mount(() => <Window id="main">{() => <FresnicaApp />}</Window>);
