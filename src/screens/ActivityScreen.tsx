// RN -> NSH port of ref-mobile/src/features/activity/{ActivityScreen,ActivityFiltersSheet,OperationDetailsScreen}.tsx
// StyleSheet/FlatList/Modal replaced with inline theme styles, Scroll, BottomSheet, signal/computed.
// Business filtering & explorer URLs reuse verbatim src/core/ref/{activityQuantityFilter,activityAssetVisibility,transactionExplorer}.ts.
import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { t } from "../i18n";
import { isDustHistory, isNormallyHiddenHistory, toHistoryEntry } from "../core/historyDisplayVisibility";
import { entryAssetIdentities } from "../core/ref/activityAssetVisibility";
import {
  matchesActivityQuantity,
  type ActivityQuantityFilter,
} from "../core/ref/activityQuantityFilter";
import { transactionExplorerUrl } from "../core/ref/transactionExplorer";
import {
  appTheme,
  contacts,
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
  balanceLoading,
} from "../state/wallet";
import type { HistoryOperation } from "../types";
import {
  AppIcon,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  ReviewDetails,
  SearchBar,
  SelectableChip,
  hapticLight,
} from "../ui/components";

type ActivityFilter = "all" | "payment" | "claimable" | "trustline" | "offer";
type DirectionFilter = "all" | "incoming" | "outgoing";
type ComparisonFilter = "none" | "at-least" | "at-most";

export function isDustOperation(op: HistoryOperation, accountAddress?: string): boolean {
  return isDustHistory(op, accountAddress);
}

function activityAssetChipLabel(assetId: string): string {
  if (assetId === "ALL") return t("common.all");
  if (assetId === "native:XLM") return "XLM";
  if (assetId.startsWith("[")) {
    try {
      const parsed = JSON.parse(assetId) as [string, string];
      if (parsed[0]) return parsed[0];
    } catch {
      // fall through
    }
  }
  return assetId.replace(/^credit:/, "").split(":")[0];
}

function resolveParticipantLabel(address: string | null | undefined): string {
  if (!address) return "—";
  const c = contacts().find((item) => item.address === address);
  return c ? `${c.name} (${shortAddress(address)})` : shortAddress(address);
}

export function ActivityScreen() {
  const filter = signal<ActivityFilter>("all");
  const directionFilter = signal<DirectionFilter>("all");
  const assetFilter = signal<string>("ALL");
  const comparison = signal<ComparisonFilter>("none");
  const amountText = signal("");
  const query = signal("");
  const filtersOpen = signal(false);
  const selectedOp = signal<HistoryOperation | null>(null);

  const availableAssets = computed(() => {
    const addr = selectedWallet()?.address ?? "";
    const seen = new Set<string>();
    for (const op of historyOps()) {
      for (const id of entryAssetIdentities(toHistoryEntry(op, addr))) {
        seen.add(id);
      }
    }
    return ["ALL", ...Array.from(seen)];
  });

  const quantityFilter = computed<ActivityQuantityFilter>(() => {
    const dir = directionFilter();
    const cmp = comparison();
    const amt = amountText().trim();
    const ast = assetFilter();
    return {
      ...(dir === "incoming" || dir === "outgoing" ? { direction: dir } : {}),
      ...(ast !== "ALL" ? { asset: ast } : {}),
      ...(cmp !== "none" && amt ? { comparison: cmp, amount: amt } : {}),
    };
  });

  const activeAdvancedFilterCount = computed(() => {
    let count = 0;
    if (filter() !== "all") count += 1;
    if (directionFilter() !== "all") count += 1;
    if (assetFilter() !== "ALL") count += 1;
    if (comparison() !== "none" && amountText().trim()) count += 1;
    return count;
  });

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
    const addr = selectedWallet()?.address ?? "";
    const qf = quantityFilter();
    const hasQuantityFilter = Boolean(qf.direction || qf.asset || (qf.comparison && qf.amount));

    return list.filter((op) => {
      if (!showTech && isNormallyHiddenHistory(op, addr)) return false;
      if (hideDust && isDustHistory(op, addr)) return false;
      const kind = op.type.toLowerCase();
      if (f === "payment" && !kind.includes("payment") && !kind.includes("create_account")) return false;
      if (f === "claimable" && !kind.includes("claim")) return false;
      if (f === "trustline" && !kind.includes("trust")) return false;
      if (f === "offer" && !kind.includes("offer")) return false;
      if (hasQuantityFilter && !matchesActivityQuantity(toHistoryEntry(op, addr), qf)) return false;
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

  const resetAllFilters = () => {
    filter.set("all");
    directionFilter.set("all");
    assetFilter.set("ALL");
    comparison.set("none");
    amountText.set("");
  };

  const opIcon = (opType: string) => {
    const k = opType.toLowerCase();
    if (k.includes("offer") || k.includes("swap") || k.includes("path_payment")) return "arrowLeftRight" as const;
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

      <Scroll style={{ flex: 1 }} refreshing={balanceLoading()} onRefresh={() => void refreshHorizon({ force: true })}>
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
            <If when={directionFilter() !== "all"}>
              <SelectableChip
                label={directionFilter()}
                selected={true}
                removable={true}
                onPress={() => directionFilter.set("all")}
              />
            </If>
            <If when={assetFilter() !== "ALL"}>
              <SelectableChip
                label={assetFilter()}
                selected={true}
                removable={true}
                onPress={() => assetFilter.set("ALL")}
              />
            </If>
            <If when={activeAdvancedFilterCount() > 0}>
              <SelectableChip
                label={t("common.reset")}
                selected={false}
                onPress={resetAllFilters}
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
                <Text
                  style={{
                    fontSize: 14,
                    color: appTheme().colors.textSecondary,
                    marginTop: 8,
                    textAlign: "center",
                    lineHeight: 20,
                  }}
                >
                  {t("activity.emptyHint")}
                </Text>
              </View>
            }
          >
            <View style={{ gap: 14 }}>
              <If when={pendingTxs().length > 0}>
                <GroupedCard>
                  <Each of={pendingTxs()} key={(tx) => tx.tx_hash}>
                    {(tx) => (
                      <ListRow
                        leading={
                          <View
                            style={{
                              width: 40,
                              height: 40,
                              borderRadius: 20,
                              backgroundColor: appTheme().colors.surfaceMuted,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <AppIcon name="clock" size={18} color={appTheme().colors.textSecondary} />
                          </View>
                        }
                        title={tx().kind}
                        subtitle={tx().submitted_at}
                        value={shortAddress(tx().tx_hash)}
                      />
                    )}
                  </Each>
                </GroupedCard>
              </If>

              <If when={sessionSubmissions().length > 0}>
                <GroupedCard>
                  <Each of={sessionSubmissions()} key={(s) => s.id}>
                    {(sub) => (
                      <ListRow
                        leading={
                          <View
                            style={{
                              width: 40,
                              height: 40,
                              borderRadius: 20,
                              backgroundColor: appTheme().colors.surfaceMuted,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <AppIcon name="send" size={18} color={appTheme().colors.actionPrimary} />
                          </View>
                        }
                        title={sub().summary}
                        subtitle={sub().status}
                        value={sub().hash ? shortAddress(sub().hash!) : undefined}
                      />
                    )}
                  </Each>
                </GroupedCard>
              </If>

              <If when={filteredOps().length > 0}>
                <GroupedCard>
                  <Each of={filteredOps()} key={(op) => `${op.txHash}:${op.operationId}`}>
                    {(op) => (
                      <ListRow
                        leading={
                          <View
                            style={{
                              width: 40,
                              height: 40,
                              borderRadius: 20,
                              backgroundColor: appTheme().colors.surfaceMuted,
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <AppIcon
                              name={opIcon(op().type)}
                              size={18}
                              color={appTheme().colors.actionPrimary}
                            />
                          </View>
                        }
                        title={op().summary}
                        subtitle={`${op().type} · ${op().createdAt}`}
                        value={op().amount ? formatDisplayAmount(op().amount!) : undefined}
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

      {/* Upgraded ActivityFiltersSheet powered by verbatim ref-mobile activityQuantityFilter.ts */}
      <BottomSheet
        open={filtersOpen()}
        title={t("activity.filters")}
        onClose={() => filtersOpen.set(false)}
      >
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
            {t("activity.opType")}
          </Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <SelectableChip label={t("common.all")} selected={filter() === "all"} onPress={() => filter.set("all")} />
            <SelectableChip label={t("activity.payments")} selected={filter() === "payment"} onPress={() => filter.set("payment")} />
            <SelectableChip label={t("home.claimable")} selected={filter() === "claimable"} onPress={() => filter.set("claimable")} />
            <SelectableChip label={t("activity.trustlines")} selected={filter() === "trustline"} onPress={() => filter.set("trustline")} />
            <SelectableChip label={t("home.offers")} selected={filter() === "offer"} onPress={() => filter.set("offer")} />
          </View>

          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
            Direction
          </Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <SelectableChip label={t("common.all")} selected={directionFilter() === "all"} onPress={() => directionFilter.set("all")} />
            <SelectableChip label={t("activity.incoming")} selected={directionFilter() === "incoming"} onPress={() => directionFilter.set("incoming")} />
            <SelectableChip label={t("activity.outgoing")} selected={directionFilter() === "outgoing"} onPress={() => directionFilter.set("outgoing")} />
          </View>

          <If when={availableAssets().length > 1}>
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                Asset
              </Text>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Each of={availableAssets()} key={(a) => a}>
                  {(assetId) => (
                    <SelectableChip
                      label={activityAssetChipLabel(assetId())}
                      selected={assetFilter() === assetId()}
                      onPress={() => assetFilter.set(assetId())}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>

          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
            {t("activity.amountFilter")}
          </Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <SelectableChip label={t("activity.any")} selected={comparison() === "none"} onPress={() => comparison.set("none")} />
            <SelectableChip label={t("activity.atLeast")} selected={comparison() === "at-least"} onPress={() => comparison.set("at-least")} />
            <SelectableChip label={t("activity.atMost")} selected={comparison() === "at-most"} onPress={() => comparison.set("at-most")} />
          </View>
          <If when={comparison() !== "none"}>
            <FieldInput
              label={t("activity.thresholdAmount")}
              placeholder="e.g. 10"
              value={amountText()}
              onChange={(v) => amountText.set(v)}
            />
          </If>

          <FresnicaButton
            label={dustFiltered() ? t("activity.showDust") : t("activity.hideDust")}
            variant="secondary"
            onPress={() => void setDustFiltered(!dustFiltered())}
          />
          <FresnicaButton
            label={showTechnicalActivity() ? `Hide: ${t("activity.showTechnical")}` : t("activity.showTechnical")}
            variant="secondary"
            onPress={() => void setShowTechnicalActivity(!showTechnicalActivity())}
          />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <FresnicaButton label={t("activity.resetFilters")} variant="secondary" onPress={resetAllFilters} />
            </View>
            <View style={{ flex: 1 }}>
              <FresnicaButton label={t("common.done")} onPress={() => filtersOpen.set(false)} />
            </View>
          </View>
        </View>
      </BottomSheet>

      {/* Upgraded OperationDetailsSheet using verbatim ref-mobile transactionExplorerUrl */}
      <BottomSheet
        open={selectedOp() !== null}
        title={t("activity.opDetails")}
        onClose={() => selectedOp.set(null)}
      >
        <If when={selectedOp()}>
          {(op) => (
            <View style={{ gap: 12 }}>
              <ReviewDetails
                title={op().summary}
                rows={[
                  { label: t("activity.opId"), value: op().operationId },
                  { label: t("activity.type"), value: op().type },
                  { label: t("activity.timestamp"), value: op().createdAt },
                  ...(op().amount
                    ? [{ label: t("common.amount"), value: `${formatDisplayAmount(op().amount!)} ${op().asset ?? "XLM"}` }]
                    : []),
                  ...(op().from ? [{ label: t("activity.from"), value: resolveParticipantLabel(op().from) }] : []),
                  ...(op().to ? [{ label: t("activity.to"), value: resolveParticipantLabel(op().to) }] : []),
                  { label: t("activity.txHash"), value: shortAddress(op().txHash) },
                ]}
              />
              <FresnicaButton
                label={t("activity.copyTxHash")}
                variant="secondary"
                icon="copy"
                onPress={() => {
                  void Clipboard.writeText(op().txHash);
                  statusBanner.set(t("activity.copiedTxHash"));
                }}
              />
              <FresnicaButton
                label={t("activity.viewExplorer")}
                variant="secondary"
                icon="globe"
                onPress={() => {
                  const netId = network() === "mainnet" ? "stellar-mainnet" : "stellar-testnet";
                  const url = transactionExplorerUrl(netId, op().txHash);
                  if (url) {
                    void Clipboard.writeText(url);
                    statusBanner.set(t("activity.copiedExplorer"));
                  }
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
