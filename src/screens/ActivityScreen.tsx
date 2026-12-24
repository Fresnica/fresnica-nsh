// RN -> NSH port of ref-mobile/src/features/activity/{ActivityScreen,ActivityFiltersSheet,OperationDetailsScreen}.tsx
// StyleSheet/FlatList/Modal replaced with inline theme styles, Scroll, BottomSheet, signal/computed.
// Business filtering & explorer URLs reuse verbatim src/core/ref/{activityQuantityFilter,activityAssetVisibility,transactionExplorer}.ts.
import { Clipboard, Scroll, Text, View, cleanup, computed, effect, lifecycle, signal } from "nsh";
import {submissionKindLabel,submissionStatusLabel} from "../core/activitySubmissionPresentation";
import { t,locale } from "../i18n";
import { activityStack, selectedOperation,activeTab } from "../state/navigation";
import { isDustHistory, refIsNormallyHiddenHistory, toHistoryEntry } from "../core/historyDisplayVisibility";
import { entryAssetIdentities,visibleByAssetPreference } from "../core/ref/activityAssetVisibility";
import {
  matchesActivityQuantity,
  type ActivityQuantityFilter,
} from "../core/ref/activityQuantityFilter";
import {activityDateLabel,localActivityDay} from "../core/ref/activityDate";
import {activityRowPresentation} from "../core/ref/activityRowPresentation";
import {matchesActivityFilter,matchesActivitySearch,type ActivityFilter as RefActivityFilter} from "../core/ref/activityList";
import {isPathSwap} from "../core/ref/pathPaymentHistory";
import {claimableDisplay} from "../core/marketClaimableView";
import type {ClaimRisk} from "../core/ref/historyDisplayVisibility";
import {selectionScope} from "../core/history/operationSelection";
import { transactionExplorerUrl } from "../core/ref/transactionExplorer";
import {
  appTheme,
  contacts,
  dustFiltered,
  formatDisplayAmount,
  historyOps,historyTimeline,loadOlderHistory,backfillHistory,ledgerReadScopeKey,wallets,claimableBalances,getClaimableSpam,ledgerReadRevision,
  network,
  pendingTxs,
  canAcceleratePendingTx,
  discardFeeBump,
  prepareFeeBump,
  submitFeeBump,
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
import type { HistoryOperation, PendingTx } from "../types";
import type { FeeBumpAuthorization, PreparedFeeBump } from "../state/wallet";
import type { ReviewAuthorizationStamp } from "../core/reviewAuthorization";
import {
  TransactionAuthorizationFields,
  bindReviewAuthorization,
  createTransactionAuthorization,
  signingReviewContext,
} from "../ui/TransactionAuthorization";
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

type ActivityFilter = RefActivityFilter | "claimable";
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
  const showFailed=signal(false),hiddenActivityAssets=signal<ReadonlySet<string>>(new Set());
  const now=signal(new Date());
  effect(()=>{
    if(lifecycle()!=="active"||activeTab()!=="activity")return;
    let timer:ReturnType<typeof setTimeout>;
    const tick=()=>{const date=new Date();now.set(date);const midnight=new Date(date);midnight.setHours(24,0,0,0);timer=setTimeout(tick,Math.min(60000,midnight.getTime()-date.getTime()+20));};
    tick();return ()=>clearTimeout(timer);
  });
  effect(()=>{const timeline=historyTimeline();if(activeTab()==="activity"&&lifecycle()==="active"&&timeline.source==="online"&&!timeline.stale&&!timeline.headLoading&&!timeline.olderError&&timeline.nextCursor&&!timeline.backfilling&&!timeline.loadingOlder)queueMicrotask(()=>void backfillHistory());});
  const names=computed(()=>{const out=new Map(wallets().map(w=>[w.address,w.label||w.name]));for(const c of contacts())if(!c.memo&&contacts().filter(x=>x.address===c.address&&!x.memo).length===1&&!out.has(c.address))out.set(c.address,c.name);return out;});
  const feeBump = useActivityFeeBump();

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
    if(showFailed())count+=1;
    if(hiddenActivityAssets().size)count+=1;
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

  const claimableRisk=computed(()=>{
    const source=selectedWallet()?.address;
    activeTab();ledgerReadRevision();
    const risk=new Map<string,ClaimRisk>();
    if(source)for(const row of claimableDisplay(claimableBalances(),source,now().getTime(),()=>false,getClaimableSpam)){
      risk.set(row.id.toLowerCase(),row.risk==="SUSPECT"?"SUSPICIOUS":row.risk);
    }
    return risk;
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
      const entry=toHistoryEntry(op,addr);
      if (!showTech && refIsNormallyHiddenHistory(entry,addr,claimableRisk())) return false;
      if (hideDust && isDustHistory(op, addr)) return false;
      if(!visibleByAssetPreference(entry,hiddenActivityAssets(),showTech))return false;
      if(entry.kind==="failed"&&!showFailed()&&f!=="failed")return false;
      if(f==="payments"&&entry.kind==="path-payment"&&isPathSwap(entry))return false;
      if(f==="other"&&(entry.kind==="offer"||entry.kind==="liquidity-pool"))return false;
      if (f==="claimable"?!["claimable-create","claimable-reference","clawback"].includes(entry.kind):!matchesActivityFilter(entry,f))return false;
      if (hasQuantityFilter && !matchesActivityQuantity(entry, qf)) return false;
      if (q && !matchesActivitySearch(entry,q,t,formatDisplayAmount,names()))return false;
      return true;
    });
  });

  const grouped=computed(()=>{
    const groups=new Map<string,{day:string;date:Date;ops:HistoryOperation[]}>();
    for(const op of filteredOps()){const date=new Date(op.createdAt);const day=localActivityDay(date);if(!groups.has(day))groups.set(day,{day,date,ops:[]});groups.get(day)!.ops.push(op);}
    return [...groups.values()];
  });
  const row=(op:HistoryOperation)=>activityRowPresentation(toHistoryEntry(op,selectedWallet()?.address??""),t,formatDisplayAmount,names());
  const hasContent = computed(
    () =>
      filteredOps().length > 0 ||
      Boolean(feeBump.notice()) || pendingTxs().length > 0 ||
      sessionSubmissions().length > 0
  );

  const resetAllFilters = () => {
    filter.set("all");
    directionFilter.set("all");
    assetFilter.set("ALL");
    comparison.set("none");
    amountText.set("");
    hiddenActivityAssets.set(new Set());showFailed.set(false);
  };
  let filterScope="";
  effect(()=>{const next=network()+":"+(selectedWallet()?.address??"");if(next!==filterScope){filterScope=next;resetAllFilters();query.set("");filtersOpen.set(false);}});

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
              onPress={() => void refreshHorizon({force:true})}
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
                label={filter()==="claimable"?t("home.claimable"):t(`activity.filter.${filter()}`)}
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

          <If when={historyTimeline().source==="cache"||historyTimeline().stale||historyTimeline().refreshFailed}>
            <Text style={{fontSize:13,color:appTheme().colors.textSecondary}}>{historyTimeline().refreshFailed?t("activity.cache.refreshFailed"):t("activity.cache.staleMessage")}</Text>
          </If>
          <If when={historyTimeline().headLoading&&historyTimeline().operations.length===0}>
            <Text style={{fontSize:13,color:appTheme().colors.textSecondary}}>{t("activity.state.loadingTitle")}</Text>
          </If>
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
              <If when={feeBump.notice()}>
                {(notice) => <Text style={{ color: appTheme().colors.textSecondary }}>{notice()}</Text>}
              </If>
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
                        title={submissionKindLabel(tx().kind,t)}
                        subtitle={tx().submitted_at+" · "+t("activity.detail.status.pending")}
                        value={shortAddress(tx().tx_hash)}
                        trailing={
                          <If when={canAcceleratePendingTx(tx())} else={
                            <If when={tx().fee_bump_in_flight}>
                              <Text style={{ color: appTheme().colors.textSecondary }}>
                                {t("activity.feeBumpChecking")}
                              </Text>
                            </If>
                          }>
                            <FresnicaButton
                              label={t("activity.feeBumpPrepare")}
                              variant="secondary"
                              disabled={feeBump.busy() || feeBump.review() !== null}
                              onPress={() => void feeBump.prepare(tx())}
                            />
                          </If>
                        }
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
                        title={submissionKindLabel(sub().kind,t)}
                        subtitle={submissionStatusLabel(sub().status,t)}
                        value={sub().hash ? shortAddress(sub().hash!) : undefined}
                      />
                    )}
                  </Each>
                </GroupedCard>
              </If>

              <Each of={grouped()} key={group=>group.day}>
                {group=><View style={{gap:8}}>
                  <Text style={{fontSize:13,fontWeight:"600",color:appTheme().colors.textSecondary}}>{Number.isFinite(group().date.getTime())?activityDateLabel(group().date,now(),new Intl.DateTimeFormat(locale(),{year:"numeric",month:"long",day:"numeric"}),t):t("activity.detail.status.unknown")}</Text>
                  <GroupedCard><Each of={group().ops} key={op=>op.operationId}>
                    {op=><ListRow
                        leading={<View style={{width:40,height:40,borderRadius:20,backgroundColor:appTheme().colors.surfaceMuted,alignItems:"center",justifyContent:"center"}}><AppIcon name={opIcon(op().type)} size={18} color={appTheme().colors.actionPrimary}/></View>}
                        title={row(op()).title}
                        subtitle={row(op()).operation}
                        value={row(op()).money?row(op()).money!.amount+" "+row(op()).money!.asset.code:row(op()).reserveMoney?.map(m=>m.amount+" "+m.asset.code).join(" / ")}
                        navigation={true}
                        onPress={()=>{hapticLight();selectionScope.set(ledgerReadScopeKey());selectedOperation.set(op());activityStack.push("operation-details");}}
                      />}
                  </Each></GroupedCard>
                </View>}
              </Each>
            </View>
          </If>
          <If when={historyTimeline().olderError}>
            <Text style={{fontSize:13,color:appTheme().colors.textSecondary}}>{t("activity.loadMoreError")}</Text>
          </If>
          <If when={historyTimeline().nextCursor&&!historyTimeline().stale}>
            <FresnicaButton label={t("activity.loadOlder")} variant="secondary" disabled={historyTimeline().headLoading||historyTimeline().loadingOlder||historyTimeline().backfilling} onPress={()=>void loadOlderHistory()}/>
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
            <SelectableChip label={t("activity.payments")} selected={filter() === "payments"} onPress={() => filter.set("payments")} />
            <SelectableChip label={t("home.claimable")} selected={filter() === "claimable"} onPress={() => filter.set("claimable")} />
            <SelectableChip label={t("activity.trustlines")} selected={filter() === "trustlines"} onPress={() => filter.set("trustlines")} />
            <SelectableChip label={t("home.offers")} selected={filter() === "offers"} onPress={() => filter.set("offers")} />
            {(["accounts","swaps","pools","failed","other"] as const).map(f=><SelectableChip label={t(`activity.filter.${f}`)} selected={filter()===f} onPress={()=>filter.set(f)}/>)}
          </View>

          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
            {t("activity.filters.direction")}
          </Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <SelectableChip label={t("common.all")} selected={directionFilter() === "all"} onPress={() => directionFilter.set("all")} />
            <SelectableChip label={t("activity.incoming")} selected={directionFilter() === "incoming"} onPress={() => directionFilter.set("incoming")} />
            <SelectableChip label={t("activity.outgoing")} selected={directionFilter() === "outgoing"} onPress={() => directionFilter.set("outgoing")} />
          </View>

          <If when={availableAssets().length > 1}>
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                {t("activity.filters.asset")}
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

          <SelectableChip label={t("activity.filters.showFailed")} selected={showFailed()} onPress={()=>showFailed.set(!showFailed())}/>
          <If when={availableAssets().length>1}>
            <Text style={{fontSize:12,fontWeight:"600",color:appTheme().colors.textSecondary}}>{t("activity.filters.editHidden")}</Text>
            <View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>
              <Each of={availableAssets().filter(id=>id!=="ALL")} key={id=>id}>
                {id=><SelectableChip label={activityAssetChipLabel(id())} selected={hiddenActivityAssets().has(id())} onPress={()=>{const next=new Set(hiddenActivityAssets());if(next.has(id()))next.delete(id());else next.add(id());hiddenActivityAssets.set(next);}}/>}
              </Each>
            </View>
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

      <BottomSheet
        sensitive={feeBump.auth.sheet.open()}
        open={feeBump.review() !== null}
        title={t("activity.feeBumpTitle")}
        onClose={feeBump.close}
      >
        <If when={feeBump.review()}>
          {(prep) => (
            <View style={{ gap: 12 }}>
              <Text style={{ color: appTheme().colors.textSecondary }}>{t("activity.feeBumpHint")}</Text>
              <ReviewDetails
                title={t("activity.feeBumpTitle")}
                rows={[
                  { label: t("activity.feeBumpNetwork"), value: t(`network.${prep().review.network}`) },
                  { label: t("activity.txHash"), value: prep().review.originalHash },
                  { label: t("activity.feeBumpSource"), value: shortAddress(prep().review.source) },
                  { label: t("activity.feeBumpOriginal"), value: `${prep().review.originalFeeXlm} XLM` },
                  { label: t("activity.feeBumpMaxLabel"), value: `${prep().review.feeXlm} XLM` },
                ]}
              />
              <If when={feeBump.auth.sheet.open()} else={
                <View style={{ gap: 8 }}>
                  <If when={feeBump.error()}>
                    {(error) => <Text style={{ color: appTheme().colors.negative }}>{error()}</Text>}
                  </If>
                  <FresnicaButton
                    label={t("activity.feeBumpSubmit")}
                    icon="shieldCheck"
                    disabled={feeBump.busy() || !feeBump.auth.canConfirm()}
                    onPress={feeBump.auth.confirm}
                  />
                  <If when={feeBump.auth.canOfferPassphrase()}>
                    <FresnicaButton
                      label={t("session.usePassphrase")}
                      variant="secondary"
                      onPress={feeBump.auth.openPassphrase}
                    />
                  </If>
                </View>
              }>
                <View style={{ gap: 8 }}>
                  <TransactionAuthorizationFields {...feeBump.auth.sheet} />
                  <FresnicaButton label={t("common.back")} variant="secondary"
                    disabled={feeBump.busy()} onPress={feeBump.auth.sheet.close} />
                </View>
              </If>
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}

function useActivityFeeBump() {
  type ReviewedFeeBump = PreparedFeeBump & { authorization: ReviewAuthorizationStamp };
  const review = signal<ReviewedFeeBump | null>(null);
  const busy = signal(false);
  const notice = signal<string | null>(null);
  const error = signal<string | null>(null);
  let generation = 0;
  let disposed = false;
  const retire = () => {
    const prep = review();
    if (prep) discardFeeBump(prep.prepId);
    review.set(null);
  };

  function failure(err: unknown): string {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("fee-bump-fee-unavailable")) return t("activity.feeBumpFeeUnavailable");
    if (message.includes("fee-bump-status-unknown")) return t("activity.feeBumpUncertain");
    if (message.includes("fee-bump-unavailable")) return t("activity.feeBumpUnavailable");
    return message;
  }

  const prepare = async (row: PendingTx) => {
    if (busy() || review()) return;
    const scope = signingReviewContext("activity");
    if (!scope || lifecycle() === "background") return;
    const request = ++generation;
    const current = () => !disposed && request === generation && lifecycle() !== "background" &&
      signingReviewContext("activity") === scope;
    busy.set(true);
    notice.set(null);
    error.set(null);
    try {
      const prep = await prepareFeeBump(row);
      const stamp = current() ? bindReviewAuthorization("activity", scope, prep.review) : null;
      if (!stamp) {
        discardFeeBump(prep.prepId);
        return;
      }
      review.set({ ...prep, authorization: stamp });
    } catch (err) {
      if (current()) notice.set(failure(err));
    } finally {
      if (current()) busy.set(false);
    }
  };

  async function send(prep: ReviewedFeeBump, method: FeeBumpAuthorization) {
    const current = () => !disposed && review() === prep && lifecycle() !== "background" &&
      signingReviewContext("activity") === prep.authorization.scope;
    try {
      const result=await submitFeeBump(prep, method);
      if(result.status==="uncertain"){
        if(current()){retire();notice.set(t("activity.feeBumpUncertain")+" "+result.hash);}
        void refreshHorizon({force:true});
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("fee-bump-")) {
        if (current()) { retire(); notice.set(failure(err)); }
        void refreshHorizon({ force: true });
        return;
      }
      throw err;
    }
    if (current()) { retire(); notice.set(t("activity.feeBumpSent")); }
    void refreshHorizon({ force: true });
  }

  let previousScope: string | null | undefined;
  effect(() => {
    const scope = lifecycle() === "background" ? null : signingReviewContext("activity");
    if (scope !== previousScope) {
      previousScope = scope;
      const stamp = ++generation;
      queueMicrotask(() => {
        if (disposed || stamp !== generation) return;
        retire();
        error.set(null);
        notice.set(null);
        busy.set(false);
      });
    }
  });
  cleanup(() => {
    disposed = true;
    ++generation;
    const prep = review();
    if (prep) discardFeeBump(prep.prepId);
  });
  const auth = createTransactionAuthorization({
    route: "activity",
    retireOnBackground: true,
    review,
    setBusy: (value) => busy.set(value),
    error,
    setError: (value) => error.set(value),
    retire: (expired) => {
      retire();
      if (expired) notice.set(t("passphrase.review.expired"));
    },
    useBiometrics: (prep, attempt) => send(prep, { attempt }),
    usePassphrase: (prep, passphrase) => send(prep, { passphrase }),
  });
  return {
    auth, review, busy, prepare, notice, error,
    close: () => {
      retire();
      error.set(null);
    },
  };
}
