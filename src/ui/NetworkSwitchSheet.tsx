import { Text, View, computed, signal } from "nsh";
import { Button } from "nsh/base";
import { t } from "../i18n";
import { networkSheetOpen } from "../state/navigation";
import {
  addHorizonNode,
  appTheme,
  developerMode,
  horizonDotColor,
  horizonHealth,
  network,
  networkNodes,
  nodeProbeKey,
  nodeProbeResults,
  probeHorizonNode,
  refreshHorizon,
  removeHorizonNode,
  selectHorizonNode,
} from "../state/wallet";
import type { NetworkId } from "../types";
import {
  AppIcon,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  IconButton,
  hapticLight,
} from "./components";

type SheetPrompt =
  | { kind: "select"; net: NetworkId; endpoint: string }
  | { kind: "remove"; net: NetworkId; endpoint: string }
  | { kind: "add"; net: NetworkId }
  | { kind: "added"; net: NetworkId; endpoint: string };

export function NetworkSwitchSheet() {
  const expandedNet = signal<NetworkId>(network());
  const prompt = signal<SheetPrompt | null>(null);
  const endpointInput = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);

  const visibleNetworks = computed<NetworkId[]>(() =>
    developerMode() ? ["mainnet", "testnet"] : ["mainnet"],
  );

  const networkTitle = (net: NetworkId) =>
    net === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull");

  const nodesFor = (net: NetworkId): { defaultEp: string; activeEp: string; list: string[] } => {
    const cfg = networkNodes();
    if (cfg) {
      const entry = net === "mainnet" ? cfg.mainnet : cfg.testnet;
      return {
        defaultEp: entry.defaultEndpoint,
        activeEp: entry.activeEndpoint,
        list: [entry.defaultEndpoint, ...entry.customNodes],
      };
    }
    const def = net === "mainnet" ? "https://horizon.stellar.org" : "https://horizon-testnet.stellar.org";
    return { defaultEp: def, activeEp: def, list: [def] };
  };

  const resetPrompt = () => {
    prompt.set(null);
    errMsg.set(null);
    endpointInput.set("");
  };

  const closeSheet = () => {
    resetPrompt();
    networkSheetOpen.set(false);
  };

  const handleConfirmSelect = async (net: NetworkId, endpoint: string) => {
    if (busy()) return;
    busy.set(true);
    errMsg.set(null);
    try {
      await selectHorizonNode(net, endpoint);
      resetPrompt();
      networkSheetOpen.set(false);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleConfirmRemove = async (net: NetworkId, endpoint: string) => {
    if (busy()) return;
    busy.set(true);
    errMsg.set(null);
    try {
      await removeHorizonNode(net, endpoint);
      resetPrompt();
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleAddServer = async (net: NetworkId) => {
    if (busy() || !endpointInput().trim()) return;
    busy.set(true);
    errMsg.set(null);
    try {
      const res = await addHorizonNode(net, endpointInput().trim());
      endpointInput.set("");
      prompt.set({ kind: "added", net, endpoint: res.endpoint });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleProbe = async (net: NetworkId, endpoint: string) => {
    if (busy()) return;
    busy.set(true);
    errMsg.set(null);
    try {
      await probeHorizonNode(net, endpoint);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const radioCircle = (checked: boolean) => (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
        borderWidth: 2,
        borderColor: checked ? appTheme().colors.actionPrimary : appTheme().colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <If when={checked}>
        <View
          style={{
            width: 10,
            height: 10,
            borderRadius: 5,
            backgroundColor: appTheme().colors.actionPrimary,
          }}
        />
      </If>
    </View>
  );

  const healthStatusText = () => {
    const h = horizonHealth();
    if (h.status === "failover") {
      return t("network.statusFailover", { endpoint: h.servedEndpoint ?? "" });
    }
    if (h.status === "cached") return t("network.statusCached");
    if (h.status === "offline") return t("network.statusOffline");
    return t("network.statusOnline");
  };

  const sheetTitle = () => {
    const p = prompt();
    if (!p) return t("network.switchTitle");
    if (p.kind === "add") return t("network.addServer");
    if (p.kind === "added") return t("network.added");
    if (p.kind === "remove") return t("network.removeConfirm");
    return t("network.switchConfirm");
  };

  return (
    <BottomSheet
      open={networkSheetOpen()}
      title={sheetTitle()}
      onClose={closeSheet}
    >
      <If when={prompt() === null}>
        <View style={{ gap: 12 }}>
          {/* Active Horizon live health / failover status bar */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 12,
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
            <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, fontWeight: "600", color: appTheme().colors.textPrimary }}>
              {healthStatusText()}
            </Text>
            <If when={horizonHealth().status !== "online"}>
              <Button
                accessibilityLabel={t("network.retry")}
                onPress={() => void refreshHorizon({ force: true })}
                style={{ paddingHorizontal: 8, paddingVertical: 4 }}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.actionPrimary }}>
                  {t("network.retry")}
                </Text>
              </Button>
            </If>
          </View>

          {/* Expandable per-network cards (Mainnet always; Testnet in Developer Mode) */}
          <Each of={visibleNetworks()} key={(id) => id}>
            {(netId) => {
              const isCurrentNet = () => network() === netId();
              const isExpanded = () => visibleNetworks().length === 1 || expandedNet() === netId();
              const info = () => nodesFor(netId());
              return (
                <View
                  style={{
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: isCurrentNet() ? appTheme().colors.actionPrimary : appTheme().colors.border,
                    backgroundColor: appTheme().colors.background,
                    overflow: "hidden",
                  }}
                >
                  {/* Network card header */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      borderBottomWidth: isExpanded() ? 1 : 0,
                      borderBottomColor: appTheme().colors.separatorSubtle,
                    }}
                  >
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor:
                          isCurrentNet()
                            ? horizonDotColor()
                            : netId() === "mainnet"
                              ? appTheme().colors.positive
                              : appTheme().colors.warning,
                      }}
                    />
                    <Button
                      accessibilityLabel={networkTitle(netId())}
                      onPress={() => {
                        hapticLight();
                        expandedNet.set(netId());
                        errMsg.set(null);
                      }}
                      style={{ flex: 1, gap: 2 }}
                    >
                      <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                        {networkTitle(netId())}
                      </Text>
                      <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                        {info().activeEp.replace(/^https:\/\//, "")}
                      </Text>
                    </Button>
                    <Button
                      accessibilityLabel={networkTitle(netId())}
                      disabled={busy()}
                      onPress={() => {
                        hapticLight();
                        expandedNet.set(netId());
                        if (!isCurrentNet()) {
                          prompt.set({ kind: "select", net: netId(), endpoint: info().activeEp });
                        }
                      }}
                      style={{ padding: 6 }}
                    >
                      {radioCircle(isCurrentNet())}
                    </Button>
                  </View>

                  {/* Expanded Endpoints list */}
                  <If when={isExpanded()}>
                    <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                        <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                          {t("network.endpoints")}
                        </Text>
                        <IconButton
                          icon="plus"
                          size={18}
                          color={appTheme().colors.actionPrimary}
                          accessibilityLabel={t("network.addServer")}
                          onPress={() => {
                            endpointInput.set("");
                            errMsg.set(null);
                            prompt.set({ kind: "add", net: netId() });
                          }}
                        />
                      </View>

                      <Each of={info().list} key={(ep) => `${netId()}:${ep}`}>
                        {(ep, idx) => {
                          const selected = () => ep() === info().activeEp;
                          const active = () => isCurrentNet() && selected();
                          const builtIn = () => ep() === info().defaultEp;
                          const probe = () => nodeProbeResults()[nodeProbeKey(netId(), ep())];
                          const isFailoverServing = () =>
                            isCurrentNet() && horizonHealth().failoverUsed && horizonHealth().servedEndpoint === ep();
                          return (
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 8,
                                paddingVertical: 8,
                                borderBottomWidth: idx() < info().list.length - 1 ? 1 : 0,
                                borderBottomColor: appTheme().colors.separatorSubtle,
                              }}
                            >
                              <Button
                                accessibilityLabel={ep()}
                                disabled={busy() || active()}
                                onPress={() => {
                                  if (!active()) prompt.set({ kind: "select", net: netId(), endpoint: ep() });
                                }}
                                style={{ flex: 1, gap: 2 }}
                              >
                                <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                                  {ep()}
                                </Text>
                                <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                                  {builtIn() ? t("network.defaultNode") : t("network.customNode")}
                                  {active() ? ` · ${t("network.current")}` : ""}
                                  {isFailoverServing() ? ` · ${t("network.failoverTag")}` : ""}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 11,
                                    color:
                                      probe()?.status === "reachable"
                                        ? appTheme().colors.positive
                                        : probe()
                                          ? appTheme().colors.negative
                                          : appTheme().colors.textTertiary,
                                  }}
                                >
                                  {probe()
                                    ? probe()!.status === "reachable"
                                      ? t("network.reachable")
                                      : probe()!.status === "wrong-network"
                                        ? t("network.wrongNetwork")
                                        : t("network.unavailable")
                                    : t("network.notTested")}
                                </Text>
                              </Button>

                              <IconButton
                                icon="refreshCw"
                                size={16}
                                color={appTheme().colors.textSecondary}
                                accessibilityLabel={`Test ${ep()}`}
                                onPress={() => void handleProbe(netId(), ep())}
                              />
                              <If when={!builtIn()}>
                                <IconButton
                                  icon="trash2"
                                  size={16}
                                  color={appTheme().colors.negative}
                                  accessibilityLabel={`${t("network.removeConfirm")} ${ep()}`}
                                  onPress={() => prompt.set({ kind: "remove", net: netId(), endpoint: ep() })}
                                />
                              </If>
                              <Button
                                accessibilityLabel={`Select ${ep()}`}
                                disabled={busy()}
                                onPress={() => {
                                  if (!active()) prompt.set({ kind: "select", net: netId(), endpoint: ep() });
                                }}
                                style={{ padding: 4 }}
                              >
                                {radioCircle(selected())}
                              </Button>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>

          <If when={errMsg()}>
            {(err) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
            )}
          </If>
        </View>
      </If>

      {/* Add Horizon Server prompt */}
      <If when={prompt()?.kind === "add"}>
        <View style={{ gap: 12 }}>
          <FieldInput
            label={t("network.addServer")}
            placeholder="https://"
            value={endpointInput()}
            onChange={(v) => endpointInput.set(v)}
          />
          <If when={errMsg()}>
            {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
          </If>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <View style={{ flex: 1 }}>
              <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={resetPrompt} />
            </View>
            <View style={{ flex: 1 }}>
              <FresnicaButton
                label={t("network.verifyAndAdd")}
                disabled={busy() || !endpointInput().trim()}
                onPress={() => {
                  const p = prompt();
                  if (p?.kind === "add") void handleAddServer(p.net);
                }}
              />
            </View>
          </View>
        </View>
      </If>

      {/* Confirm Select Network/Node prompt */}
      <If when={prompt()?.kind === "select"}>
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
            {(() => {
              const p = prompt();
              if (!p || p.kind !== "select") return "";
              return p.net !== network()
                ? t("network.switchNetworkConfirm", { net: networkTitle(p.net) })
                : t("network.switchNodeConfirm", { net: networkTitle(p.net) });
            })()}
          </Text>
          <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
            {(() => {
              const p = prompt();
              return p && p.kind === "select" ? p.endpoint : "";
            })()}
          </Text>
          <If when={errMsg()}>
            {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
          </If>
          <FresnicaButton
            label={t("network.switchNow")}
            disabled={busy()}
            onPress={() => {
              const p = prompt();
              if (p?.kind === "select") void handleConfirmSelect(p.net, p.endpoint);
            }}
          />
          <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={resetPrompt} />
        </View>
      </If>

      {/* Server Added prompt */}
      <If when={prompt()?.kind === "added"}>
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
            {(() => {
              const p = prompt();
              return p && p.kind === "added" ? networkTitle(p.net) : "";
            })()}
          </Text>
          <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
            {(() => {
              const p = prompt();
              return p && p.kind === "added" ? p.endpoint : "";
            })()}
          </Text>
          <FresnicaButton
            label={t("network.switchNow")}
            disabled={busy()}
            onPress={() => {
              const p = prompt();
              if (p?.kind === "added") void handleConfirmSelect(p.net, p.endpoint);
            }}
          />
          <FresnicaButton label={t("network.notNow")} variant="secondary" onPress={resetPrompt} />
        </View>
      </If>

      {/* Confirm Remove Custom Server prompt */}
      <If when={prompt()?.kind === "remove"}>
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
            {(() => {
              const p = prompt();
              return p && p.kind === "remove" ? p.endpoint : "";
            })()}
          </Text>
          <If when={errMsg()}>
            {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
          </If>
          <FresnicaButton
            label={t("network.removeConfirm")}
            variant="danger"
            disabled={busy()}
            onPress={() => {
              const p = prompt();
              if (p?.kind === "remove") void handleConfirmRemove(p.net, p.endpoint);
            }}
          />
          <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={resetPrompt} />
        </View>
      </If>
    </BottomSheet>
  );
}
