import { ErrorBoundary, Image, Scroll, Text, View, effect, lifecycle, mount, signal } from "nsh";
import { Button, NavPage, NavStack } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { flushQueuedDeepLinks, initDeepLinkListener } from "./src/state/deepLink";
import { loadWcSessions } from "./src/state/walletConnect";
import { Window } from "nsh/desktop";
import { t } from "./src/i18n";
import { AccountDetailsScreen } from "./src/screens/AccountDetailsScreen";
import { ActivityScreen } from "./src/screens/ActivityScreen";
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
  dappsStack,
  globalScannerOpen,
  homeStack,
  isOnRootRoute,
  navigateToSend,
  openFexShortcut,
  networkSheetOpen,
  openDappInBrowser,
  openSettingsRoute,
  settingsStack,
} from "./src/state/navigation";
import {
  accountPickerOpen,
  appLockEnabled,
  appLocked,
  appTheme,
  biometricsAvailable,
  bootstrapWallet,
  developerMode,
  errorBanner,
  grantDapp,
  hiddenWallets,
  horizonDotColor,
  horizonHealth,
  network,
  networkNodes,
  selectHorizonNode,
  selectWallet,
  selectedWallet,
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
import type { TabId } from "./src/types";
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

  return (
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
                          <If when={route === "claimables"}>
                            <ClaimableScreen />
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>

                  <If when={activeTab() === "activity"}>
                    <ActivityScreen />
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
                        onPress={() => {
                          hapticLight();
                          actionsSheetOpen.set(true);
                        }}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 14,
                          backgroundColor: themeMode() === "dark" ? "#101312" : "#101312",
                          borderWidth: themeMode() === "dark" ? 1 : 0,
                          borderColor: appTheme().colors.border,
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
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "600",
                      color: appTheme().colors.textSecondary,
                    }}
                  >
                    {t("actions.quick")}
                  </Text>
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <ActionTile
                        icon="arrowUpRight"
                        label={t("home.send")}
                        disabled={!selectedWallet()}
                        onPress={() => navigateToSend()}
                      />
                      <ActionTile
                        icon="arrowLeftRight"
                        label={t("home.swap")}
                        disabled={!selectedWallet()}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("home");
                          homeStack.setRoutes(["home", "swap"]);
                        }}
                      />
                    </View>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <ActionTile
                        icon="arrowDownLeft"
                        label={t("home.receive")}
                        disabled={!selectedWallet()}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("home");
                          homeStack.setRoutes(["home", "request"]);
                        }}
                      />
                      <ActionTile
                        icon="layers"
                        label={t("home.manageAssets")}
                        disabled={!selectedWallet()}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("home");
                          homeStack.setRoutes(["home", "manage-assets"]);
                        }}
                      />
                    </View>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <ActionTile
                        icon="trendingUp"
                        label={t("home.markets")}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("home");
                          homeStack.setRoutes(["home", "markets"]);
                        }}
                      />
                      <ActionTile
                        icon="wallet"
                        label={t("home.details")}
                        disabled={!selectedWallet()}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("home");
                          homeStack.setRoutes(["home", "account-details"]);
                        }}
                      />
                    </View>
                    <If when={showFexTab()}>
                      <View style={{ flexDirection: "row", gap: 10 }}>
                        <ActionTile
                          icon="history"
                          label={t("tab.activity")}
                          onPress={() => {
                            actionsSheetOpen.set(false);
                            activeTab.set("activity");
                          }}
                        />
                      </View>
                    </If>
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <ActionTile
                        icon="clock"
                        label={t("home.claimable")}
                        disabled={!selectedWallet()}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("home");
                          homeStack.setRoutes(["home", "claimables"]);
                        }}
                      />
                      <ActionTile
                        icon="link2"
                        label={t("dapps.title")}
                        onPress={() => {
                          actionsSheetOpen.set(false);
                          activeTab.set("dapps");
                        }}
                      />
                    </View>
                  </View>
                  <FresnicaButton
                    label={t("common.scanQr")}
                    variant="dark"
                    icon="scanLine"
                    onPress={() => {
                      actionsSheetOpen.set(false);
                      globalScannerOpen.set(true);
                    }}
                  />
                </BottomSheet>

                <BottomSheet
                  open={accountPickerOpen()}
                  title={t("home.selectWallet")}
                  onClose={() => accountPickerOpen.set(false)}
                >
                  <GroupedCard>
                    <Each of={visibleWallets()} key={(w) => w.name}>
                      {(w) => (
                        <ListRow
                          title={walletDisplayName(w())}
                          subtitle={`${shortAddress(w().address)} · ${w().protected ? t("common.protected") : t("common.watchOnly")}`}
                          leading={<AccountAvatar address={w().address} size={36} />}
                          selected={selectedWallet()?.name === w().name}
                          onPress={() => selectWallet(w().name)}
                        />
                      )}
                    </Each>
                    <If when={selectedWallet()}>
                      <ListRow
                        title={t("home.details")}
                        leading={
                          <View
                            style={{
                              width: 36,
                              height: 36,
                              borderRadius: 10,
                              backgroundColor: appTheme().colors.surfaceMuted,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <AppIcon name="info" size={18} color={appTheme().colors.textSecondary} />
                          </View>
                        }
                        navigation={true}
                        last={true}
                        onPress={() => {
                          accountPickerOpen.set(false);
                          activeTab.set("home");
                          homeStack.push("account-details");
                        }}
                      />
                    </If>
                  </GroupedCard>
                  <FresnicaButton
                    label={`+ ${t("home.addWallet")}`}
                    variant="secondary"
                    onPress={() => {
                      accountPickerOpen.set(false);
                      activeTab.set("home");
                      homeStack.push("add-account");
                    }}
                  />
                </BottomSheet>

                <BottomSheet
                  open={networkSheetOpen()}
                  title={t("network.switchTitle")}
                  onClose={() => networkSheetOpen.set(false)}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      borderRadius: 12,
                      backgroundColor: appTheme().colors.surfaceMuted,
                    }}
                  >
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: horizonDotColor(),
                      }}
                    />
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 13,
                        fontWeight: "500",
                        color: appTheme().colors.textPrimary,
                      }}
                    >
                      {(() => {
                        const h = horizonHealth();
                        if (h.status === "failover") return t("network.statusFailover", { endpoint: h.servedEndpoint ?? "" });
                        if (h.status === "cached") return t("network.statusCached");
                        if (h.status === "offline") return t("network.statusOffline");
                        return t("network.statusOnline");
                      })()}
                    </Text>
                  </View>
                  <GroupedCard>
                    <Each
                      of={[
                        ...(networkNodes()
                          ? [networkNodes()!.mainnet.defaultEndpoint, ...networkNodes()!.mainnet.customNodes]
                          : ["https://horizon.stellar.org"]),
                      ]}
                      key={(ep) => `mainnet:${ep}`}
                    >
                      {(ep) => (
                        <ListRow
                          title={t("network.mainnetFull")}
                          subtitle={
                            horizonHealth().failoverUsed && horizonHealth().servedEndpoint === ep()
                              ? `${ep()} · ${t("network.failoverTag")}`
                              : ep()
                          }
                          selected={network() === "mainnet" && (networkNodes()?.mainnet.activeEndpoint ?? "https://horizon.stellar.org") === ep()}
                          trailing={
                            <If when={network() === "mainnet" && (networkNodes()?.mainnet.activeEndpoint ?? "https://horizon.stellar.org") === ep()}>
                              <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} strokeWidth={2.4} />
                            </If>
                          }
                          onPress={() => {
                            networkSheetOpen.set(false);
                            void selectHorizonNode("mainnet", ep());
                          }}
                        />
                      )}
                    </Each>
                    <If when={developerMode()}>
                      <Each
                        of={[
                          ...(networkNodes()
                            ? [networkNodes()!.testnet.defaultEndpoint, ...networkNodes()!.testnet.customNodes]
                            : ["https://horizon-testnet.stellar.org"]),
                        ]}
                        key={(ep) => `testnet:${ep}`}
                      >
                        {(ep) => (
                          <ListRow
                            title={t("network.testnetFull")}
                            subtitle={
                              horizonHealth().failoverUsed && horizonHealth().servedEndpoint === ep()
                                ? `${ep()} · ${t("network.failoverTag")}`
                                : ep()
                            }
                            selected={network() === "testnet" && (networkNodes()?.testnet.activeEndpoint ?? "https://horizon-testnet.stellar.org") === ep()}
                            trailing={
                              <If when={network() === "testnet" && (networkNodes()?.testnet.activeEndpoint ?? "https://horizon-testnet.stellar.org") === ep()}>
                                <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} strokeWidth={2.4} />
                              </If>
                            }
                            onPress={() => {
                              networkSheetOpen.set(false);
                              void selectHorizonNode("testnet", ep());
                            }}
                          />
                        )}
                      </Each>
                    </If>
                    <ListRow
                      title={t("network.manageServers")}
                      navigation={true}
                      last={true}
                      onPress={() => {
                        networkSheetOpen.set(false);
                        openSettingsRoute("network-settings");
                      }}
                    />
                  </GroupedCard>
                </BottomSheet>

                <QrScannerSheet
                  open={globalScannerOpen()}
                  title={t("common.scanQr")}
                  onClose={() => globalScannerOpen.set(false)}
                  onDecoded={(raw) => {
                    if (raw.startsWith("https://")) {
                      grantDapp(raw);
                      openDappInBrowser(raw);
                    } else {
                      navigateToSend(raw);
                    }
                  }}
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
  );
}

mount(() => <Window id="main">{() => <FresnicaApp />}</Window>);
