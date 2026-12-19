import { ErrorBoundary, Scroll, Text, View, effect, lifecycle, mount, signal } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { t } from "./src/i18n";
import { AccountDetailsScreen } from "./src/screens/AccountDetailsScreen";
import { ActivityScreen } from "./src/screens/ActivityScreen";
import { DappScreen } from "./src/screens/DappScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { ReceiveScreen } from "./src/screens/ReceiveScreen";
import { SendScreen } from "./src/screens/SendScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";
import {
  accountDetailsMode,
  accountPickerOpen,
  activeTab,
  appLockEnabled,
  appLocked,
  appTheme,
  biometricsAvailable,
  bootstrapWallet,
  clearHomeSubModes,
  errorBanner,
  mainnetWriteEnabled,
  network,
  receiveMode,
  selectWallet,
  selectedWallet,
  sendMode,
  shortAddress,
  statusBanner,
  unlockAppWithBiometrics,
  unlockAppWithPasscode,
  wallets,
} from "./src/state/wallet";
import type { TabId } from "./src/types";
import {
  AccountAvatar,
  AppBrandMark,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
} from "./src/ui/components";

const TAB_KEYS: Array<{ id: TabId; labelKey: "tab.home" | "tab.activity" | "tab.dapps" | "tab.settings" }> = [
  { id: "home", labelKey: "tab.home" },
  { id: "activity", labelKey: "tab.activity" },
  { id: "dapps", labelKey: "tab.dapps" },
  { id: "settings", labelKey: "tab.settings" },
];

export function FresnicaApp() {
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
            <View
              style={{
                minHeight: 56,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                paddingHorizontal: appTheme().spacing.md,
                paddingVertical: appTheme().spacing.sm,
                backgroundColor: appTheme().colors.surface,
                borderBottomWidth: 1,
                borderColor: appTheme().colors.separatorSubtle,
                gap: appTheme().spacing.sm,
              }}
            >
              <AppBrandMark label="Fresnica" />

              <View style={{ flexDirection: "row", alignItems: "center", gap: appTheme().spacing.sm }}>
                <If when={selectedWallet()}>
                  {(w) => (
                    <Button
                      accessibilityLabel="Switch Wallet"
                      onPress={() => accountPickerOpen.set(true)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: appTheme().radii.pill,
                        borderWidth: 1,
                        borderColor: appTheme().colors.border,
                        backgroundColor: appTheme().colors.surfaceMuted,
                      }}
                    >
                      <AccountAvatar address={w().address} size={20} />
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "600",
                          color: appTheme().colors.textPrimary,
                        }}
                      >
                        {w().name}
                      </Text>
                    </Button>
                  )}
                </If>

                <View
                  style={{
                    backgroundColor:
                      network() === "testnet"
                        ? appTheme().colors.actionPrimarySubtle
                        : mainnetWriteEnabled()
                          ? appTheme().colors.negativeMuted
                          : appTheme().colors.warningMuted,
                    borderRadius: appTheme().radii.pill,
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "700",
                      color:
                        network() === "testnet"
                          ? appTheme().colors.onActionPrimarySubtle
                          : mainnetWriteEnabled()
                            ? appTheme().colors.negative
                            : appTheme().colors.warning,
                    }}
                  >
                    {network() === "testnet"
                      ? t("network.testnet")
                      : mainnetWriteEnabled()
                        ? "Mainnet · Live"
                        : t("network.mainnet")}
                  </Text>
                </View>
              </View>
            </View>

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
                    <Text
                      style={{
                        color: appTheme().colors.onActionPrimarySubtle,
                        fontWeight: "700",
                        fontSize: 12,
                      }}
                    >
                      OK
                    </Text>
                  </Button>
                </View>
              )}
            </If>

            <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 16 }}>
              <If when={activeTab() === "home" && accountDetailsMode()}>
                <AccountDetailsScreen />
              </If>
              <If when={activeTab() === "home" && !accountDetailsMode() && sendMode()}>
                <SendScreen />
              </If>
              <If
                when={
                  activeTab() === "home" && !accountDetailsMode() && !sendMode() && receiveMode()
                }
              >
                <ReceiveScreen />
              </If>
              <If
                when={
                  activeTab() === "home" &&
                  !accountDetailsMode() &&
                  !sendMode() &&
                  !receiveMode()
                }
              >
                <HomeScreen />
              </If>
              <If when={activeTab() === "activity"}>
                <ActivityScreen />
              </If>
              <If when={activeTab() === "dapps"}>
                <DappScreen />
              </If>
              <If when={activeTab() === "settings"}>
                <SettingsScreen />
              </If>
            </Scroll>

            <BottomSheet
              open={accountPickerOpen()}
              title="Select Wallet"
              onClose={() => accountPickerOpen.set(false)}
            >
              <View style={{ gap: 6 }}>
                <If
                  when={wallets().length > 0}
                  else={
                    <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                      No wallets on {network()} yet.
                    </Text>
                  }
                >
                  <Each of={wallets()} key={(w) => w.name}>
                    {(item) => (
                      <ListRow
                        title={item().name}
                        subtitle={`${shortAddress(item().address)} · ${item().protected ? "Protected signer" : "Watch-only"}`}
                        leading={<AccountAvatar address={item().address} size={32} />}
                        trailingText={selectedWallet()?.name === item().name ? "Active" : undefined}
                        onPress={() => selectWallet(item().name)}
                      />
                    )}
                  </Each>
                </If>
              </View>
            </BottomSheet>

            <View
              style={{
                flexDirection: "row",
                borderTopWidth: 1,
                borderColor: appTheme().colors.separatorSubtle,
                backgroundColor: appTheme().colors.surface,
                paddingHorizontal: 8,
                paddingVertical: 6,
                gap: 6,
              }}
            >
              <Each of={TAB_KEYS} key={(tab) => tab.id}>
                {(tab) => (
                  <Button
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: appTheme().radii.md,
                      alignItems: "center",
                      backgroundColor:
                        activeTab() === tab().id &&
                        !sendMode() &&
                        !receiveMode() &&
                        !accountDetailsMode()
                          ? appTheme().colors.actionPrimarySubtle
                          : appTheme().colors.surface,
                    }}
                    onPress={() => {
                      clearHomeSubModes();
                      activeTab.set(tab().id);
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight:
                          activeTab() === tab().id &&
                          !sendMode() &&
                          !receiveMode() &&
                          !accountDetailsMode()
                            ? "700"
                            : "500",
                        color:
                          activeTab() === tab().id &&
                          !sendMode() &&
                          !receiveMode() &&
                          !accountDetailsMode()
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
