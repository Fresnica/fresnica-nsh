import { Scroll, Text, View, cleanup, effect, signal } from "nsh";
import { Button } from "nsh/base";
import { t } from "../i18n";
import { networkSheetOpen } from "../state/navigation";
import {
  addHorizonNode,
  appTheme,
  developerMode,
  editHorizonNode,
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
  GroupedCard,
  IconButton,
  SegmentedControl,
  StatusPill,
  SubpageHeader,
} from "./components";

type Review = { kind: "review"; from: NetworkId; target: NetworkId; endpoint: string; back: "overview" | "manage" };
type Manage = { kind: "manage"; net: NetworkId; back: Review | null };
type Page =
  | { kind: "overview" }
  | Review
  | Manage
  | { kind: "add"; manage: Manage }
  | { kind: "edit" | "remove"; endpoint: string; manage: Manage };

const networkTitle = (net: NetworkId) => t(net === "mainnet" ? "network.mainnetFull" : "network.testnetFull");
const allowed = (net: NetworkId) => net === "mainnet" || developerMode();
const overview: Page = { kind: "overview" };

function nodesFor(net: NetworkId) {
  const entry = networkNodes()?.[net];
  const builtIn = entry?.defaultEndpoint ?? (net === "mainnet"
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org");
  const list = [builtIn, ...(entry?.customNodes ?? [])];
  const saved = entry?.activeEndpoint ?? builtIn;
  return { builtIn, list, saved: list.includes(saved) ? saved : builtIn };
}

function nodeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("invalid-endpoint")) return t("network.errInvalid");
  if (message.includes("duplicate-node")) return t("network.errDuplicate");
  if (message.includes("node-limit")) return t("network.errLimit");
  if (message.includes("wrong-network")) return t("network.errWrongNetwork");
  if (message.includes("built-in-node")) return t("network.errBuiltIn");
  if (message.includes("selected-node-protected")) return t("networkManage.error.selected-node-protected");
  return t("network.errUnavailable");
}

export function NetworkSwitchSheet(props: { embedded?: boolean; onBack?: () => void } = {}) {
  const page = signal<Page>(props.embedded ? { kind: "manage", net: network(), back: null } : overview);
  const menuOpen = signal(false);
  const endpointInput = signal("");
  const busy = signal<"verify" | "commit" | null>(null);
  const error = signal<string | null>(null);
  let epoch = 0;
  let alive = true;
  const isOpen = () => alive && (props.embedded === true || networkSheetOpen());
  cleanup(() => { alive = false; epoch++; });

  const go = (next: Page) => {
    epoch++;
    menuOpen.set(false);
    error.set(null);
    endpointInput.set(next.kind === "edit" ? next.endpoint : "");
    page.set(next);
  };
  const close = () => {
    if (busy() === "commit") return;
    busy.set(null);
    go(overview);
    if (props.embedded) props.onBack?.();
    else networkSheetOpen.set(false);
  };
  // Navigation or locking can dismiss the parent without invoking its close callback.
  effect(() => {
    if (props.embedded) return;
    if (!networkSheetOpen()) {
      const closedAt = ++epoch;
      // Reset outside the effect's reactive run; never reset a newly opened sheet.
      void Promise.resolve().then(() => {
        if (closedAt === epoch && !networkSheetOpen()) {
          busy.set(null);
          go(overview);
        }
      });
    }
    return () => { epoch++; };
  });

  const begin = (target: NetworkId, endpoint: string, back: Review["back"]) => {
    if (!busy() && allowed(target)) go({ kind: "review", from: network(), target, endpoint, back });
  };
  const sameReview = (r: Review) => allowed(r.target) && network() === r.from &&
    nodesFor(r.target).list.includes(r.endpoint);
  const confirmSwitch = async (r: Review) => {
    if (busy() || !sameReview(r)) return;
    const op = ++epoch;
    busy.set("verify");
    menuOpen.set(false);
    error.set(null);
    try {
      const result = await probeHorizonNode(r.target, r.endpoint);
      if (op !== epoch || !isOpen() || page() !== r) return;
      if (!sameReview(r) || result.status !== "reachable") {
        error.set(t(result.status === "wrong-network" ? "network.errWrongNetwork" : "network.errUnavailable"));
        return;
      }
      busy.set("commit");
      await selectHorizonNode(r.target, r.endpoint);
      if (op === epoch && isOpen()) {
        busy.set(null);
        if (props.embedded) go(overview);
        else close();
      }
    } catch (err) {
      if (op === epoch && isOpen()) error.set(nodeError(err));
    } finally {
      if (op === epoch) busy.set(null);
    }
  };

  const leaveReview = (r: Review) => {
    if (busy() === "commit") return;
    busy.set(null);
    go(r.back === "manage" ? { kind: "manage", net: r.target, back: null } : overview);
  };

  const leaveManage = (m: Manage) => {
    if (busy()) return;
    if (m.back && m.back.from === network() && allowed(m.back.target)) {
      const nodes = nodesFor(m.back.target);
      go({
        ...m.back,
        endpoint: nodes.list.includes(m.back.endpoint) ? m.back.endpoint : nodes.saved,
      });
    } else {
      go(overview);
    }
  };

  const manageEdit = async (p: Extract<Page, { kind: "add" | "edit" | "remove" }>) => {
    const net = p.manage.net;
    const input = endpointInput().trim();
    if (busy() || !allowed(net) || (p.kind !== "remove" && !input)) return;
    if (p.kind !== "add") {
      const info = nodesFor(net);
      if (p.endpoint === info.saved || p.endpoint === info.builtIn || !info.list.includes(p.endpoint)) return;
    }
    const op = ++epoch;
    busy.set("commit");
    error.set(null);
    try {
      let next = p.manage;
      if (p.kind === "add") await addHorizonNode(net, input);
      else if (p.kind === "remove") removeHorizonNode(net, p.endpoint);
      else {
        const res = await editHorizonNode(net, p.endpoint, input);
        if (next.back?.target === net && next.back.endpoint === p.endpoint) {
          next = { ...next, back: { ...next.back, endpoint: res.endpoint } };
        }
      }
      if (op === epoch && isOpen()) {
        busy.set(null);
        go(next);
      }
    } catch (err) {
      if (op === epoch && isOpen()) error.set(nodeError(err));
    } finally {
      if (op === epoch) busy.set(null);
    }
  };

  const testNode = async (net: NetworkId, endpoint: string) => {
    if (busy() || !allowed(net)) return;
    const op = ++epoch;
    busy.set("verify");
    error.set(null);
    try {
      await probeHorizonNode(net, endpoint);
    } catch (err) {
      if (op === epoch && isOpen()) error.set(nodeError(err));
    } finally {
      if (op === epoch) busy.set(null);
    }
  };

  const healthText = () => {
    const status = horizonHealth();
    if (status.status === "failover") return t("network.statusFailover", { endpoint: status.servedEndpoint ?? "" });
    if (status.status === "cached") return t("network.statusCached");
    if (status.status === "offline") return t("network.statusOffline");
    return t("network.statusOnline");
  };
  const title = () => {
    const p = page();
    if (p.kind === "manage") return t("networkSwitch.manageNodes");
    if (p.kind === "review") return p.from === p.target ? t("network.switchConfirm")
      : t("network.switchNetworkConfirm", { net: networkTitle(p.target) });
    if (p.kind === "add") return t("network.addServer");
    if (p.kind === "edit") return t("networkSwitch.editNode");
    if (p.kind === "remove") return t("network.removeConfirm");
    return t("network.switchTitle");
  };
  const errText = () => (
    <If when={error()}>{(message) => <Text style={{ color: appTheme().colors.negative }}>{message()}</Text>}</If>
  );
  const panel = () => ({
    padding: 12,
    borderWidth: 1,
    borderRadius: 12,
    borderColor: appTheme().colors.separatorSubtle,
    backgroundColor: appTheme().colors.surfaceMuted,
  });
  const endpointStyle = () => ({
    fontSize: 13,
    color: appTheme().colors.textSecondary,
  });

  const body = () => (
    <View style={{ gap: 12 }}>
      <If when={page().kind === "overview"}>
        <View style={{ gap: 12 }}>
          <View style={{ ...panel(), gap: 5 }}>
            <Text style={endpointStyle()}>{t("networkManage.currentNetwork")}</Text>
            <Text style={{ fontSize: 16, fontWeight: "700", color: appTheme().colors.textPrimary }}>
              {networkTitle(network())}
            </Text>
            <Text style={endpointStyle()}>{nodesFor(network()).saved}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: horizonDotColor() }} />
              <Text style={{ ...endpointStyle(), flex: 1 }}>{healthText()}</Text>
              <If when={horizonHealth().status !== "online"}>
                <Button accessibilityLabel={t("network.retry")} onPress={() => void refreshHorizon({ force: true })}>
                  <Text style={{ color: appTheme().colors.actionPrimary }}>{t("network.retry")}</Text>
                </Button>
              </If>
            </View>
          </View>
          <If when={developerMode()}>
            <FresnicaButton
              label={t("networkSwitch.switchTo", { network: networkTitle(network() === "mainnet" ? "testnet" : "mainnet") })}
              onPress={() => {
                const target = network() === "mainnet" ? "testnet" : "mainnet";
                begin(target, nodesFor(target).saved, "overview");
              }}
            />
          </If>
          <FresnicaButton
            label={t("networkSwitch.manageNodes")}
            variant="secondary"
            onPress={() => go({ kind: "manage", net: network(), back: null })}
          />
        </View>
      </If>

      <If when={page().kind === "review" ? page() as Review : null}>
        {(draft) => (
          <View style={{ gap: 12 }}>
            <If when={draft().from !== draft().target}>
              <View style={{ ...panel(), flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={endpointStyle()}>{t("networkManage.currentNetwork")}</Text>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {networkTitle(draft().from)}
                  </Text>
                </View>
                <AppIcon name="chevronRight" size={18} color={appTheme().colors.textSecondary} />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={endpointStyle()}>{t("networkSwitch.targetNetwork")}</Text>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.actionPrimary }}>
                    {networkTitle(draft().target)}
                  </Text>
                </View>
              </View>
            </If>
            <Button
              accessibilityLabel={t("networkSwitch.chooseNode")}
              disabled={!!busy()}
              onPress={() => menuOpen.set(!menuOpen())}
              style={{ ...panel(), flexDirection: "row", alignItems: "center", gap: 10 }}
            >
              <Text style={{ ...endpointStyle(), flex: 1 }}>{draft().endpoint}</Text>
              <AppIcon name={menuOpen() ? "chevronUp" : "chevronDown"} size={18} />
            </Button>
            <If when={menuOpen()}>
              <GroupedCard>
                <Each of={nodesFor(draft().target).list} key={(node) => node}>
                  {(node) => (
                    <Button
                      accessibilityLabel={node()}
                      onPress={() => {
                        const p = draft();
                        if (!busy() && allowed(p.target) && nodesFor(p.target).list.includes(node())) {
                          go({ ...p, endpoint: node() });
                        }
                      }}
                      style={{ padding: 12, flexDirection: "row", alignItems: "center", gap: 8 }}
                    >
                      <Text style={{ ...endpointStyle(), flex: 1 }}>{node()}</Text>
                      <If when={node() === draft().endpoint}>
                        <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
                      </If>
                    </Button>
                  )}
                </Each>
                <FresnicaButton
                  label={t("networkSwitch.manageNodes")}
                  variant="secondary"
                  onPress={() => go({ kind: "manage", net: draft().target, back: draft() })}
                />
              </GroupedCard>
            </If>
            {errText()}
            <View style={{ flexDirection: "row", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <FresnicaButton label={t("common.cancel")} variant="secondary"
                  disabled={busy() === "commit"} onPress={() => leaveReview(draft())} />
              </View>
              <View style={{ flex: 1 }}>
                <FresnicaButton label={t(busy() ? "networkManage.working" : "networkSwitch.confirmSwitch")}
                  disabled={!!busy() || !sameReview(draft())} onPress={() => void confirmSwitch(draft())} />
              </View>
            </View>
          </View>
        )}
      </If>

      <If when={page().kind === "manage" ? page() as Manage : null}>
        {(manage) => (
          <View style={{ gap: 12 }}>
            <If when={developerMode()}>
              <SegmentedControl
                options={[
                  { id: "mainnet", label: t("network.mainnet") },
                  { id: "testnet", label: t("network.testnet") },
                ]}
                selected={manage().net}
                onSelect={(net: NetworkId) => { if (!busy() && allowed(net)) go({ ...manage(), net }); }}
              />
            </If>
            <GroupedCard>
              <Each of={nodesFor(manage().net).list} key={(node) => node}>
                {(node, index) => {
                  const info = () => nodesFor(manage().net);
                  const selected = () => info().saved === node();
                  const preset = () => info().builtIn === node();
                  const probe = () => nodeProbeResults()[nodeProbeKey(manage().net, node())];
                  return (
                    <View style={{
                      padding: 12,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      borderBottomWidth: index() < info().list.length - 1 ? 1 : 0,
                      borderBottomColor: appTheme().colors.separatorSubtle,
                    }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                          {node()}
                        </Text>
                        <View style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 4 }}>
                          <If when={preset()}>
                            <StatusPill label={t("networkSwitch.presetNode")} />
                          </If>
                          <If when={selected()}>
                            <StatusPill label={t("network.defaultNode")} />
                          </If>
                          <If when={probe()}>
                            {(result) => (
                              <AppIcon
                                name={result().status === "reachable" ? "check" : "x"}
                                size={15}
                                color={result().status === "reachable" ? appTheme().colors.positive : appTheme().colors.negative}
                              />
                            )}
                          </If>
                        </View>
                      </View>
                      <IconButton icon="refreshCw" size={16} disabled={!!busy()}
                        accessibilityLabel={t("networkManage.test") + ": " + node()}
                        onPress={() => void testNode(manage().net, node())} />
                      <If when={!manage().back && (manage().net !== network() || !selected())}>
                        <IconButton icon="check" size={16} disabled={!!busy()}
                          accessibilityLabel={t("common.select") + ": " + node()}
                          onPress={() => begin(manage().net, node(), "manage")} />
                      </If>
                      <If when={!preset() && !selected()}>
                        <IconButton icon="pencil" size={16} disabled={!!busy()}
                          accessibilityLabel={t("networkSwitch.editNode") + ": " + node()}
                          onPress={() => go({ kind: "edit", manage: manage(), endpoint: node() })} />
                        <IconButton icon="trash2" size={16} disabled={!!busy()} color={appTheme().colors.negative}
                          accessibilityLabel={t("common.remove") + ": " + node()}
                          onPress={() => go({ kind: "remove", manage: manage(), endpoint: node() })} />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </GroupedCard>
            {errText()}
            <FresnicaButton label={t("network.addServer")} icon="plus" disabled={!!busy()}
              onPress={() => go({ kind: "add", manage: manage() })} />
            <If when={!props.embedded}>
              <FresnicaButton label={t("common.back")} variant="secondary" disabled={!!busy()}
                onPress={() => leaveManage(manage())} />
            </If>
          </View>
        )}
      </If>

      <If when={page().kind === "add" || page().kind === "edit" || page().kind === "remove"
        ? page() as Extract<Page, { kind: "add" | "edit" | "remove" }> : null}>
        {(form) => (
          <View style={{ gap: 12 }}>
            <Text style={endpointStyle()}>{networkTitle(form().manage.net)}</Text>
            <If when={form().kind !== "remove"} else={
              <Text style={endpointStyle()}>{(form() as { endpoint: string }).endpoint}</Text>
            }>
              <FieldInput label={t("networkManage.endpoint")} placeholder="https://" value={endpointInput()}
                onChange={(value) => { if (!busy()) endpointInput.set(value); }} />
            </If>
            {errText()}
            <View style={{ flexDirection: "row", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <FresnicaButton label={t("common.cancel")} variant="secondary" disabled={!!busy()}
                  onPress={() => { if (!busy()) go(form().manage); }} />
              </View>
              <View style={{ flex: 1 }}>
                <FresnicaButton
                  label={t(form().kind === "remove" ? "common.remove"
                    : form().kind === "edit" ? "common.save" : "network.verifyAndAdd")}
                  variant={form().kind === "remove" ? "danger" : "primary"}
                  disabled={!!busy() || (form().kind !== "remove" && !endpointInput().trim())}
                  onPress={() => void manageEdit(form())}
                />
              </View>
            </View>
          </View>
        )}
      </If>
    </View>
  );
  const embeddedBack = () => {
    if (busy() === "commit") return;
    const p = page();
    if (p.kind === "review") leaveReview(p);
    else if (p.kind === "manage" && p.back) leaveManage(p);
    else if (p.kind === "add" || p.kind === "edit" || p.kind === "remove") {
      busy.set(null);
      go(p.manage);
    }
    else close();
  };
  if (props.embedded) return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader title={title()} onBack={embeddedBack} />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28 }}>{body()}</View>
      </Scroll>
    </View>
  );
  return <BottomSheet open={networkSheetOpen()} title={title()} onClose={close}>{body()}</BottomSheet>;
}
