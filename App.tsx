import { ErrorBoundary, Scroll, Text, View, effect, lifecycle, mount, signal } from "nsh";
import { Button, NavPage, NavStack } from "nsh/base";
import { Window } from "nsh/desktop";
import { t } from "./src/i18n";
import { AccountDetailsScreen } from "./src/screens/AccountDetailsScreen";
import { ActivityScreen } from "./src/screens/ActivityScreen";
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
  PrivacySettingsPage,
  SecuritySettingsPage,
  SettingsHomeScreen,
} from "./src/screens/SettingsScreen";
import { SwapScreen } from "./src/screens/SwapScreen";
import {
  activeTab,
  dappsStack,
  globalScannerOpen,
  homeStack,
  isOnRootRoute,
  navigateToSend,
  openDappInBrowser,
  settingsStack,
} from "./src/state/navigation";
import {
  accountPickerOpen,
  appLockEnabled,
  appLocked,
  appTheme,
  biometricsAvailable,
  bootstrapWallet,
  errorBanner,
  grantDapp,
  selectWallet,
  shortAddress,
  statusBanner,
  unlockAppWithBiometrics,
  unlockAppWithPasscode,
  wallets,
} from "./src/state/wallet";
import type { TabId } from "./src/types";
import { QrScannerSheet } from "./src/ui/QrScannerSheet";
import {
  AccountAvatar,
  AppBrandMark,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  hapticLight,
} from "./src/ui/components";

const TAB_ITEMS: { id: TabId; glyph: string; labelKey: "tab.home" | "tab.activity" | "tab.dapps" | "tab.settings" }[] = [
  { id: "home", glyph: "◈", labelKey: "tab.home" },
  { id: "activity", glyph: "≡", labelKey: "tab.activity" },
  { id: "dapps", glyph: "◎", labelKey: "tab.dapps" },
  { id: "settings", glyph: "⚙", labelKey: "tab.settings" },
];

function PageScroll(props: { children: any }) {
  return (
    <Scroll style={{ flex: 1 }}>
      <View style={{ padding: 16, paddingBottom: 24, gap: 14 }}>{props.children}</View>
    </Scroll>
  );
}

function FresnicaApp() {
  void bootstrapWallet();
  const unlockInput = signal("");
  const unlockError = signal<string | null>(null);
  let wasBackground = false;

  effect(() => {
    const st = lifecycle();
    if (st === "background") {
      wasBackground = true;
    } else if (st === "active" && wasBackground) {
      wasBackground = false;
      if (appLockEnabled() && wallets().some((w) => w.protected)) {
        appLocked.set(true);
      }
    }
  });

  const handleUnlock = () => {
    if (unlockAppWithPasscode(unlockInput())) {
      unlockInput.set("");
      unlockError.set(null);
    } else {
      unlockInput.set("");
      unlockError.set("Incorrect unlock passcode");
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
            Fresnica encountered an unexpected error
          </Text>
          <Text style={{ color: appTheme().colors.textSecondary }}>{String(error)}</Text>
          <FresnicaButton label="Reload" onPress={reset} />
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
                  {(err) => (
                    <View
                      style={{
                        backgroundColor: appTheme().colors.negative,
                        paddingHorizontal: 16,
                        paddingVertical: 8,
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: appTheme().colors.onDanger, fontSize: 12, flex: 1 }}>
                        {err()}
                      </Text>
                      <Button onPress={() => errorBanner.set(null)}>
                        <Text style={{ color: appTheme().colors.onDanger, fontWeight: "700", fontSize: 12 }}>
                          Dismiss
                        </Text>
                      </Button>
                    </View>
                  )}
                </If>

                <If when={statusBanner()}>
                  {(msg) => (
                    <View
                      style={{
                        backgroundColor: appTheme().colors.actionPrimarySubtle,
                        paddingHorizontal: 16,
                        paddingVertical: 6,
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: appTheme().colors.onActionPrimarySubtle, fontSize: 12, flex: 1 }}>
                        {msg()}
                      </Text>
                      <Button onPress={() => statusBanner.set(null)}>
                        <Text style={{ color: appTheme().colors.onActionPrimarySubtle, fontWeight: "700", fontSize: 12 }}>
                          OK
                        </Text>
                      </Button>
                    </View>
                  )}
                </If>

                <View style={{ flex: 1 }}>
                  <If when={activeTab() === "home"}>
                    <NavStack state={homeStack} style={{ flex: 1 }}>
                      {(route) => (
                        <NavPage headerVisible={false} style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
                          <If when={route === "home"}>
                            <PageScroll><HomeScreen /></PageScroll>
                          </If>
                          <If when={route === "add-account"}>
                            <PageScroll>
                              <OnboardingScreen
                                onBack={() => homeStack.pop()}
                                onDone={() => homeStack.popToRoot()}
                              />
                            </PageScroll>
                          </If>
                          <If when={route === "send-form"}>
                            <PageScroll><SendScreen /></PageScroll>
                          </If>
                          <If when={route === "swap"}>
                            <PageScroll><SwapScreen /></PageScroll>
                          </If>
                          <If when={route === "request"}>
                            <PageScroll><ReceiveScreen /></PageScroll>
                          </If>
                          <If when={route === "manage-assets"}>
                            <PageScroll><ManageAssetsScreen /></PageScroll>
                          </If>
                          <If when={route === "markets"}>
                            <PageScroll><MarketsScreen /></PageScroll>
                          </If>
                          <If when={route === "account-details"}>
                            <PageScroll>
                              <AccountDetailsScreen onBack={() => homeStack.pop()} />
                            </PageScroll>
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>

                  <If when={activeTab() === "activity"}>
                    <PageScroll><ActivityScreen /></PageScroll>
                  </If>

                  <If when={activeTab() === "dapps"}>
                    <NavStack state={dappsStack} style={{ flex: 1 }}>
                      {(route) => (
                        <NavPage headerVisible={false} style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
                          <If when={route === "dapps"}>
                            <PageScroll><DappDiscoverScreen /></PageScroll>
                          </If>
                          <If when={route === "dapp-browser"}>
                            <DappBrowserScreen />
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>

                  <If when={activeTab() === "settings"}>
                    <NavStack state={settingsStack} style={{ flex: 1 }}>
                      {(route) => (
                        <NavPage headerVisible={false} style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
                          <If when={route === "settings-home"}>
                            <PageScroll><SettingsHomeScreen /></PageScroll>
                          </If>
                          <If when={route === "accounts-settings"}>
                            <PageScroll><AccountsSettingsPage /></PageScroll>
                          </If>
                          <If when={route === "account-details"}>
                            <PageScroll>
                              <AccountDetailsScreen onBack={() => settingsStack.pop()} />
                            </PageScroll>
                          </If>
                          <If when={route === "add-account"}>
                            <PageScroll>
                              <OnboardingScreen
                                onBack={() => settingsStack.pop()}
                                onDone={() => settingsStack.pop()}
                              />
                            </PageScroll>
                          </If>
                          <If when={route === "address-book"}>
                            <PageScroll><AddressBookPage /></PageScroll>
                          </If>
                          <If when={route === "general-settings"}>
                            <PageScroll><GeneralSettingsPage /></PageScroll>
                          </If>
                          <If when={route === "advanced-settings"}>
                            <PageScroll><AdvancedSettingsPage /></PageScroll>
                          </If>
                          <If when={route === "security-settings"}>
                            <PageScroll><SecuritySettingsPage /></PageScroll>
                          </If>
                          <If when={route === "privacy-settings"}>
                            <PageScroll><PrivacySettingsPage /></PageScroll>
                          </If>
                          <If when={route === "connected-dapps"}>
                            <PageScroll><ConnectedDappsPage /></PageScroll>
                          </If>
                          <If when={route === "about"}>
                            <PageScroll><AboutPage /></PageScroll>
                          </If>
                        </NavPage>
                      )}
                    </NavStack>
                  </If>
                </View>

                {/* Bottom 4-Tab Bar (auto-hidden when pushed into subpages) */}
                <If when={isOnRootRoute(activeTab())}>
                  <View
                    style={{
                      minHeight: 58,
                      flexDirection: "row",
                      backgroundColor: appTheme().colors.surface,
                      borderTopWidth: 1,
                      borderColor: appTheme().colors.separatorSubtle,
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      gap: 4,
                    }}
                  >
                    <Each of={TAB_ITEMS} key={(item) => item.id}>
                      {(tab) => (
                        <Button
                          onPress={() => {
                            hapticLight();
                            activeTab.set(tab().id);
                          }}
                          style={{
                            flex: 1,
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 2,
                            borderRadius: appTheme().radii.sm,
                            paddingVertical: 4,
                            backgroundColor:
                              activeTab() === tab().id
                                ? appTheme().colors.actionPrimarySubtle
                                : "transparent",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color:
                                activeTab() === tab().id
                                  ? appTheme().colors.onActionPrimarySubtle
                                  : appTheme().colors.textSecondary,
                            }}
                          >
                            {tab().glyph}
                          </Text>
                          <Text
                            style={{
                              fontSize: 11,
                              fontWeight: "600",
                              color:
                                activeTab() === tab().id
                                  ? appTheme().colors.onActionPrimarySubtle
                                  : appTheme().colors.textSecondary,
                            }}
                          >
                            {t(tab().labelKey)}
                          </Text>
                        </Button>
                      )}
                    </Each>
                  </View>
                </If>

                <BottomSheet
                  open={accountPickerOpen()}
                  title="Select Wallet"
                  onClose={() => accountPickerOpen.set(false)}
                >
                  <Each of={wallets()} key={(w) => `${w.network}:${w.name}`}>
                    {(w) => (
                      <ListRow
                        title={w().name}
                        subtitle={`${shortAddress(w().address)} · ${w().protected ? "Protected signer" : "Watch-only"}`}
                        leading={<AccountAvatar address={w().address} size={32} />}
                        onPress={() => selectWallet(w().name)}
                      />
                    )}
                  </Each>
                  <FresnicaButton
                    label="+ Add Account"
                    variant="secondary"
                    onPress={() => {
                      accountPickerOpen.set(false);
                      activeTab.set("home");
                      homeStack.push("add-account");
                    }}
                  />
                </BottomSheet>

                <QrScannerSheet
                  open={globalScannerOpen()}
                  title="Scan QR"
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
                  <AppBrandMark label="Fresnica Locked" />
                  <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                    Enter your wallet passcode to unlock Fresnica
                  </Text>
                </View>
                <FieldInput
                  label="Unlock passcode"
                  placeholder="Enter wallet passcode"
                  value={unlockInput()}
                  masked={true}
                  onChange={(v) => unlockInput.set(v)}
                />
                <If when={unlockError()}>
                  {(err) => (
                    <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
                  )}
                </If>
                <FresnicaButton label="Unlock" onPress={handleUnlock} />
                <If when={biometricsAvailable()}>
                  <FresnicaButton
                    label="Unlock with Biometrics"
                    variant="secondary"
                    onPress={() => {
                      void unlockAppWithBiometrics().then((ok) => {
                        if (!ok) unlockError.set("Biometric unlock failed or cancelled");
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
          <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
            Content hidden while app is inactive
          </Text>
        </View>
      </If>
    </ErrorBoundary>
  );
}

mount(() => <Window id="main">{() => <FresnicaApp />}</Window>);
