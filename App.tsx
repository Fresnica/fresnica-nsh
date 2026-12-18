import { ErrorBoundary, Scroll, Text, View, mount } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { ActivityScreen } from "./src/screens/ActivityScreen";
import { DappScreen } from "./src/screens/DappScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { ReceiveScreen } from "./src/screens/ReceiveScreen";
import { SendScreen } from "./src/screens/SendScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";
import {
  activeTab,
  bootstrapWallet,
  errorBanner,
  network,
  palette,
  receiveMode,
  sendMode,
  statusBanner,
} from "./src/state/wallet";
import type { TabId } from "./src/types";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "home", label: "Home" },
  { id: "activity", label: "Activity" },
  { id: "dapps", label: "dApps" },
  { id: "settings", label: "Settings" },
];

export function FresnicaApp() {
  void bootstrapWallet();

  return (
    <ErrorBoundary
      fallback={(error, reset) => (
        <View
          style={{
            flex: 1,
            padding: 24,
            justifyContent: "center",
            gap: 12,
            backgroundColor: palette().background,
          }}
        >
          <Text style={{ fontSize: 18, fontWeight: "700", color: palette().negative }}>
            Fresnica encountered an unexpected error
          </Text>
          <Text style={{ color: palette().contentBody }}>{String(error)}</Text>
          <Button onPress={reset}>
            <Text style={{ color: palette().primary, fontWeight: "700" }}>Reload</Text>
          </Button>
        </View>
      )}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: palette().background,
          paddingTop: "env(safe-area-inset-top)",
          paddingRight: "env(safe-area-inset-right)",
          paddingBottom: "env(safe-area-inset-bottom)",
          paddingLeft: "env(safe-area-inset-left)",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 16,
            paddingVertical: 12,
            backgroundColor: palette().surface,
            borderBottomWidth: 1,
            borderColor: palette().border,
          }}
        >
          <Text style={{ fontSize: 20, fontWeight: "700", color: palette().contentPrimary }}>
            Fresnica
          </Text>
          <View
            style={{
              backgroundColor:
                network() === "testnet"
                  ? palette().accentBlueContainer
                  : palette().accentOrangeContainer,
              borderRadius: 999,
              paddingHorizontal: 10,
              paddingVertical: 4,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "700",
                color: network() === "testnet" ? palette().accentBlue : palette().accentOrange,
              }}
            >
              {network() === "testnet" ? "Testnet" : "Mainnet · Read-only"}
            </Text>
          </View>
        </View>

        <If when={errorBanner()}>
          {(err) => (
            <View
              style={{
                backgroundColor: palette().negative,
                paddingHorizontal: 16,
                paddingVertical: 8,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text style={{ color: palette().onDanger, fontSize: 12, flex: 1 }}>{err()}</Text>
              <Button onPress={() => errorBanner.set(null)}>
                <Text style={{ color: palette().onDanger, fontWeight: "700", fontSize: 12 }}>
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
                backgroundColor: palette().accentBlueContainer,
                paddingHorizontal: 16,
                paddingVertical: 6,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text style={{ color: palette().accentBlue, fontSize: 12, flex: 1 }}>{msg()}</Text>
              <Button onPress={() => statusBanner.set(null)}>
                <Text style={{ color: palette().accentBlue, fontWeight: "700", fontSize: 12 }}>
                  OK
                </Text>
              </Button>
            </View>
          )}
        </If>

        <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 16 }}>
          <If when={activeTab() === "home" && sendMode()}>
            <SendScreen />
          </If>
          <If when={activeTab() === "home" && !sendMode() && receiveMode()}>
            <ReceiveScreen />
          </If>
          <If when={activeTab() === "home" && !sendMode() && !receiveMode()}>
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

        <View
          style={{
            flexDirection: "row",
            borderTopWidth: 1,
            borderColor: palette().border,
            backgroundColor: palette().surface,
          }}
        >
          <Each of={TABS} key={(t) => t.id}>
            {(tab) => (
              <Button
                style={{
                  flex: 1,
                  paddingVertical: 12,
                  alignItems: "center",
                  backgroundColor:
                    activeTab() === tab().id ? palette().accentBlueContainer : palette().surface,
                }}
                onPress={() => {
                  sendMode.set(false);
                  receiveMode.set(false);
                  activeTab.set(tab().id);
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: activeTab() === tab().id ? "700" : "500",
                    color:
                      activeTab() === tab().id
                        ? palette().primary
                        : palette().contentSecondary,
                  }}
                >
                  {tab().label}
                </Text>
              </Button>
            )}
          </Each>
        </View>
      </View>
    </ErrorBoundary>
  );
}

mount(() => <Window id="main">{() => <FresnicaApp />}</Window>);
