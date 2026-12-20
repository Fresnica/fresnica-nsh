import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { t } from "../i18n";
import { isDustHistory, isNormallyHiddenHistory } from "../core/historyDisplayVisibility";
import {
  appTheme,
  dustFiltered,
  formatDisplayAmount,
  historyOps,
  network,
  pendingTxs,
  refreshHorizon,
  selectedWallet,
  sessionSubmissions,
  setDustFiltered,
  setShowTechnicalActivity,
  shortAddress,
  showTechnicalActivity,
  statusBanner,
} from "../state/wallet";
import type { HistoryOperation } from "../types";
import {
  AppIcon,
  BottomSheet,
  FresnicaButton,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  SearchBar,
  SelectableChip,
  hapticLight,
} from "../ui/components";

type ActivityFilter = "all" | "payment" | "claimable" | "trustline" | "offer";

export function isDustOperation(op: HistoryOperation, accountAddress?: string): boolean {
  return isDustHistory(op, accountAddress);
}

export function ActivityScreen() {
  const filter = signal<ActivityFilter>("all");
  const query = signal("");
  const filtersOpen = signal(false);
  const selectedOp = signal<HistoryOperation | null>(null);

  const dustHiddenCount = computed(() => {
    const addr = selectedWallet()?.address;
    if (!dustFiltered()) return 0;
    return historyOps().filter((op) => isDustHistory(op, addr)).length;
  });

  const filteredOps = computed(() => {
    const list = historyOps();
    const f = filter();
    const q = query().trim().toLowerCase();
    const hideDust = dustFiltered();
    const showTech = showTechnicalActivity();
    const addr = selectedWallet()?.address;
    return list.filter((op) => {
      if (!showTech && isNormallyHiddenHistory(op, addr)) return false;
      if (hideDust && isDustHistory(op, addr)) return false;
      const kind = op.type.toLowerCase();
      if (f === "payment" && !kind.includes("payment") && !kind.includes("create_account")) return false;
      if (f === "claimable" && !kind.includes("claim")) return false;
      if (f === "trustline" && !kind.includes("trust")) return false;
      if (f === "offer" && !kind.includes("offer")) return false;
      if (q && !op.summary.toLowerCase().includes(q) && !op.txHash.toLowerCase().includes(q)) return false;
      return true;
    });
  });

  const hasContent = computed(
    () =>
      filteredOps().length > 0 ||
      pendingTxs().length > 0 ||
      sessionSubmissions().length > 0
  );

  const opIcon = (opType: string) => {
    const k = opType.toLowerCase();
    if (k.includes("offer") || k.includes("swap")) return "arrowLeftRight" as const;
    if (k.includes("trust")) return "layers" as const;
    if (k.includes("claim")) return "clock" as const;
    return "arrowUpRight" as const;
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <PrimaryTabHeader
        title={t("activity.title")}
        trailing={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            <IconButton
              icon="refreshCw"
              accessibilityLabel={t("common.refresh")}
              onPress={() => void refreshHorizon()}
            />
            <IconButton
              icon="slidersVertical"
              accessibilityLabel={t("activity.filters")}
              onPress={() => filtersOpen.set(true)}
            />
          </View>
        }
      />

      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <SearchBar
            value={query()}
            placeholder={t("activity.search")}
            onChange={(v) => query.set(v)}
          />

          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <If when={dustFiltered()}>
              <SelectableChip
                label={dustHiddenCount() > 0 ? `${t("activity.dustFiltered")} (${dustHiddenCount()})` : t("activity.dustFiltered")}
                selected={true}
                removable={true}
                onPress={() => void setDustFiltered(false)}
              />
            </If>
            <If when={filter() !== "all"}>
              <SelectableChip
                label={filter()}
                selected={true}
                removable={true}
                onPress={() => filter.set("all")}
              />
            </If>
          </View>

          <If
            when={hasContent()}
            else={
              <View style={{ paddingTop: 56, alignItems: "center", justifyContent: "center" }}>
                <Text
                  style={{
                    fontSize: 18,
                    fontWeight: "700",
                    color: appTheme().colors.textPrimary,
                  }}
                >
                  {t("activity.empty")}
                </Text>
              </View>
            }
          >
            <View style={{ gap: 16 }}>
              <If when={pendingTxs().length > 0 || sessionSubmissions().length > 0}>
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                    {t("activity.recentTitle")}
                  </Text>
                  <GroupedCard>
                    <Each of={pendingTxs()} key={(p) => p.tx_hash}>
                      {(p) => (
                        <ListRow
                          leading={
                            <View
                              style={{
                                width: 38,
                                height: 38,
                                borderRadius: 12,
                                backgroundColor: appTheme().colors.warningMuted,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <AppIcon name="clock" size={18} color={appTheme().colors.warning} />
                            </View>
                          }
                          title={`Pending ${p().kind}`}
                          subtitle={`${shortAddress(p().account)} · ${p().submitted_at}`}
                        />
                      )}
                    </Each>
                    <Each of={sessionSubmissions()} key={(s) => s.id}>
                      {(entry) => (
                        <ListRow
                          leading={
                            <View
                              style={{
                                width: 38,
                                height: 38,
                                borderRadius: 12,
                                backgroundColor: appTheme().colors.actionPrimarySubtle,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <AppIcon name="check" size={18} color={appTheme().colors.primary} />
                            </View>
                          }
                          title={entry().summary}
                          subtitle={`${entry().kind} · ${entry().status}`}
                        />
                      )}
                    </Each>
                  </GroupedCard>
                </View>
              </If>

              <If when={filteredOps().length > 0}>
                <GroupedCard>
                  <Each of={filteredOps()} key={(op) => op.operationId}>
                    {(op) => (
                      <ListRow
                        leading={
                          <View
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: 12,
                              backgroundColor: appTheme().colors.surfaceMuted,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <AppIcon
                              name={opIcon(op().type)}
                              size={18}
                              color={appTheme().colors.textSecondary}
                            />
                          </View>
                        }
                        title={op().summary}
                        subtitle={`${op().createdAt} · ${op().txHash.slice(0, 12)}...`}
                        navigation={true}
                        onPress={() => {
                          hapticLight();
                          selectedOp.set(op());
                        }}
                      />
                    )}
                  </Each>
                </GroupedCard>
              </If>
            </View>
          </If>
        </View>
      </Scroll>

      <BottomSheet
        open={filtersOpen()}
        title={t("activity.filters")}
        onClose={() => filtersOpen.set(false)}
      >
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <SelectableChip label={t("common.all")} selected={filter() === "all"} onPress={() => filter.set("all")} />
          <SelectableChip label="Payments" selected={filter() === "payment"} onPress={() => filter.set("payment")} />
          <SelectableChip label={t("home.claimable")} selected={filter() === "claimable"} onPress={() => filter.set("claimable")} />
          <SelectableChip label="Trustlines" selected={filter() === "trustline"} onPress={() => filter.set("trustline")} />
          <SelectableChip label={t("home.offers")} selected={filter() === "offer"} onPress={() => filter.set("offer")} />
        </View>
        <FresnicaButton
          label={dustFiltered() ? "Show dust transactions" : "Hide dust transactions"}
          variant="secondary"
          onPress={() => void setDustFiltered(!dustFiltered())}
        />
        <FresnicaButton
          label={showTechnicalActivity() ? `Hide: ${t("activity.showTechnical")}` : t("activity.showTechnical")}
          variant="secondary"
          onPress={() => void setShowTechnicalActivity(!showTechnicalActivity())}
        />
        <FresnicaButton label={t("common.done")} onPress={() => filtersOpen.set(false)} />
      </BottomSheet>

      <BottomSheet
        open={selectedOp() !== null}
        title="Operation Details"
        onClose={() => selectedOp.set(null)}
      >
        <If when={selectedOp()}>
          {(op) => (
            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 16, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                {op().summary}
              </Text>
              <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                {`Operation ID: ${op().operationId}`}
              </Text>
              <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                {`Type: ${op().type} · ${op().createdAt}`}
              </Text>
              <If when={op().amount}>
                <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                  {`${formatDisplayAmount(op().amount!)} ${op().asset ?? "XLM"}`}
                </Text>
              </If>
              <If when={op().from}>
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                  {`From: ${shortAddress(op().from!)}`}
                </Text>
              </If>
              <If when={op().to}>
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                  {`To: ${shortAddress(op().to!)}`}
                </Text>
              </If>
              <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>
                {op().txHash}
              </Text>
              <FresnicaButton
                label="Copy tx hash"
                variant="secondary"
                icon="copy"
                onPress={() => {
                  void Clipboard.writeText(op().txHash);
                  statusBanner.set("Copied tx hash");
                }}
              />
              <FresnicaButton
                label={t("activity.viewExplorer")}
                variant="secondary"
                icon="globe"
                onPress={() => {
                  const netPath = network() === "mainnet" ? "public" : "testnet";
                  void Clipboard.writeText(`https://stellar.expert/explorer/${netPath}/tx/${op().txHash}`);
                  statusBanner.set("Copied Stellar Expert link");
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
