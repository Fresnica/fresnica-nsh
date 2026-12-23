import { Scroll, Text, View, computed, effect, signal } from "nsh";
import { swapQuoteRate } from "../core/ref/swapDisplay";
import { Button } from "nsh/base";
import { t } from "../i18n";
import type { ReviewAuthorizationStamp } from "../core/reviewAuthorization";
import {
  bindReviewAuthorization, createTransactionAuthorization, signingReviewContext,
  TransactionAuthorizationSheet,
} from "../ui/TransactionAuthorization";
import { homeStack, swapPrefillAsset, swapSelectSourceMode } from "../state/navigation";
import {
  appTheme,
  assetCatalog,
  balanceSnapshot,
  fetchAssetCatalog,
  formatDisplayAmount,
  historyOps,
  network,
  pendingTxs,
  prepareSwapOp,
  quoteSwapOp,
  selectedWallet,
  shortAddress,
  submitCustomTxOp,
  submitCustomTxWithBiometrics,
  showNetworkBadge,
  networkBadgeLabel,
} from "../state/wallet";
import type { CustomTxReview, SubmitResult, SwapQuoteResult } from "../types";
import {
  AmountHeroBox,
  AppIcon,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  GroupedCard,
  ListRow,
  ReviewDetails,
  SearchBar,
  SelectableChip,
  ReviewAssetHero,
  StatusPill,
  StickyBottomBar,
  SubpageHeader,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";

export function SwapScreen() {
  const sendAsset = signal("XLM");
  const sendAmount = signal("10");
  const destAsset = signal("");
  const slippageBps = signal(100);
  const quote = signal<SwapQuoteResult | null>(null);
  const swapPrep = signal<{ prepId: string; review: CustomTxReview; authorization: ReviewAuthorizationStamp; assetIdentity: string; sourceAmount: string } | null>(null);
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);
  const pickerOpen = signal(false);
  const sourcePickerOpen = signal(false);
  const pickerQuery = signal("");
  const customInput = signal("");
  const histFilter = signal<"all" | "successful" | "failed" | "pending">("all");

  const heldSources = computed(() => {
    const snap = balanceSnapshot();
    if (!snap || !snap.exists) return [];
    return [
      { identity: "XLM", code: "XLM", issuer: "", balance: snap.xlmBalance },
      ...snap.assets
        .filter((a) => a.identity !== "XLM" && !a.identity.startsWith("LP:"))
        .map((a) => ({
          identity: a.identity,
          code: a.identity.split(":")[0] ?? a.identity,
          issuer: a.identity.split(":")[1] ?? "",
          balance: a.balance,
        })),
    ];
  });

  const swapHistoryRows = computed(() => {
    const f = histFilter();
    const out: Array<{ key: string; title: string; subtitle: string; status: "successful" | "failed" | "pending" }> = [];
    for (const p of pendingTxs()) {
      if (p.kind.toLowerCase().includes("swap") || p.kind.toLowerCase().includes("path")) {
        out.push({
          key: `p:${p.tx_hash}`,
          title: t("home.swap"),
          subtitle: `${shortAddress(p.tx_hash)} · ${p.submitted_at.slice(0, 16).replace("T", " ")}`,
          status: "pending",
        });
      }
    }
    for (const op of historyOps()) {
      if (op.type.includes("path_payment")) {
        const failed = op.entry && "successful" in op.entry && op.entry.successful === false;
        out.push({
          key: `h:${op.operationId}`,
          title: op.summary || op.type,
          subtitle: op.createdAt.slice(0, 16).replace("T", " "),
          status: failed ? "failed" : "successful",
        });
      }
    }
    if (f === "all") return out;
    return out.filter((r) => r.status === f);
  });

  effect(() => {
    const pre = swapPrefillAsset();
    if (!pre) return;
    queueMicrotask(() => {
      swapPrefillAsset.set(null);
      sendAsset.set(pre);
    });
  });

  const pickerOptions = computed(() => {
    const q = pickerQuery().trim().toLowerCase();
    const seen = new Set<string>();
    const out: Array<{ identity: string; label: string; subtitle: string }> = [];
    const push = (identity: string, label: string, subtitle: string) => {
      if (!identity || identity.startsWith("LP:") || seen.has(identity)) return;
      if (q && !identity.toLowerCase().includes(q) && !label.toLowerCase().includes(q) && !subtitle.toLowerCase().includes(q)) {
        return;
      }
      seen.add(identity);
      out.push({ identity, label, subtitle });
    };
    push("XLM", "XLM", "Stellar Lumens");
    for (const b of balanceSnapshot()?.assets ?? []) {
      const code = b.identity.split(":")[0] ?? b.identity;
      const issuer = b.identity.includes(":") ? shortAddress(b.identity.split(":")[1] ?? "") : t("common.native");
      push(b.identity, code, `Held · ${issuer}`);
    }
    for (const c of assetCatalog()) {
      const code = c.identity.split(":")[0] ?? c.identity;
      push(c.identity, c.name ? `${code} · ${c.name}` : code, c.domain || shortAddress(c.identity.split(":")[1] ?? ""));
    }
    return out.slice(0, 40);
  });

  const flipDirection = () => {
    const from = sendAsset().trim();
    const to = destAsset().trim();
    if (!to) return;
    sendAsset.set(to);
    destAsset.set(from);
    quote.set(null);
    swapPrep.set(null);
  };

  const handleQuote = async () => {
    errMsg.set(null);
    quote.set(null);
    swapPrep.set(null);
    busy.set(true);
    try {
      quote.set(await quoteSwapOp(sendAsset(), sendAmount(), destAsset(), slippageBps()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepare = async () => {
    const scope = signingReviewContext("swap");
    if (!scope || busy()) return;
    const q = quote();
    if (!q) return;
    errMsg.set(null);
    txResult.set(null);
    // Mainnet & Testnet submissions both allowed (aligned with official Fresnica Mobile)
    busy.set(true);
    try {
      const best = q.quotes[0];
      if (!best) throw new Error(t("swap.noPathError"));
      const assetIdentity = sendAsset().trim() || "XLM";
      const sourceAmount = sendAmount().trim();
      const prep = await prepareSwapOp(assetIdentity, sourceAmount, destAsset(), best.destMin, best.path);
      const authorization = bindReviewAuthorization("swap", scope, prep.review);
      if (!authorization) throw new Error(t("passphrase.review.expired"));
      swapPrep.set({ ...prep, authorization, assetIdentity, sourceAmount });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };


  const showSubmission = (prep: NonNullable<ReturnType<typeof swapPrep>>, summary: string, res: SubmitResult) => {
    if (swapPrep() !== prep || signingReviewContext("swap") !== prep.authorization.scope) return;
    swapPrep.set(null);
    txResult.set({ title: t("swap.submitted"), summary, res });
  };
  const authorization = createTransactionAuthorization({
    route: "swap",
    review: swapPrep,
    setBusy: (value) => busy.set(value),
    error: errMsg,
    setError: (value) => errMsg.set(value),
    retire: () => swapPrep.set(null),
    useBiometrics: async (prep, attempt) => {
      const summary = prep.review.summary;
      const res = await submitCustomTxWithBiometrics(prep.prepId, "swap", summary, attempt);
      showSubmission(prep, summary, res);
    },
    usePassphrase: async (prep, passphrase) => {
      const summary = prep.review.summary;
      const res = await submitCustomTxOp(prep.prepId, passphrase, "swap", summary);
      showSubmission(prep, summary, res);
    },
  });

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("swap.title")}
        subtitle={t("swap.subtitle")}
        onBack={() => homeStack.pop()}
        trailing={
          <If when={showNetworkBadge()}>
            <StatusPill
              label={networkBadgeLabel()}
              tone={network() === "mainnet" ? "warning" : "primary"}
            />
          </If>
        }
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <If when={swapSelectSourceMode()}>
            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 16, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                {t("swap.chooseSourceTitle")}
              </Text>
              <GroupedCard>
                <Each of={heldSources()} key={(s) => s.identity}>
                  {(src, idx) => (
                    <ListRow
                      leading={<TokenAvatar identity={src().identity} size={38} />}
                      title={src().code}
                      subtitle={src().issuer ? shortAddress(src().issuer) : "Stellar Lumens"}
                      value={`${formatDisplayAmount(src().balance)} ${src().code}`}
                      last={idx() === heldSources().length - 1}
                      onPress={() => {
                        sendAsset.set(src().identity);
                        quote.set(null);
                        swapSelectSourceMode.set(false);
                      }}
                    />
                  )}
                </Each>
              </GroupedCard>
            </View>
          </If>
          <If when={!swapSelectSourceMode()}>
            <View style={{ gap: 14 }}>
          <If
            when={txResult()}
            else={
              <View style={{ gap: 14 }}>
          <If when={errMsg()}>
            {(err) => (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  padding: 12,
                  borderRadius: 14,
                  backgroundColor: appTheme().colors.negativeMuted,
                  borderWidth: 1,
                  borderColor: appTheme().colors.negative,
                }}
              >
                <AppIcon name="circleAlert" size={18} color={appTheme().colors.negative} strokeWidth={2} />
                <Text style={{ flex: 1, color: appTheme().colors.negative, fontSize: 13, lineHeight: 18 }}>
                  {err()}
                </Text>
              </View>
            )}
          </If>

          <If when={!swapPrep()}>
            <View style={{ gap: 6 }}>
              {/* Top paired AmountHeroBox: You pay */}
              <AmountHeroBox
                label={t("swap.youPay")}
                labelTrailing={
                  <If when={heldSources().find((s) => s.identity === sendAsset())}>
                    {(src) => (
                      <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                        {formatDisplayAmount(src().balance)} {src().code}
                      </Text>
                    )}
                  </If>
                }
                accessibilityLabel={t("swap.sendAmount")}
                value={sendAmount()}
                placeholder="0"
                onChange={(v) => {
                  sendAmount.set(v);
                  quote.set(null);
                }}
                trailing={
                  <Button
                    accessibilityLabel={t("swap.sendAsset")}
                    onPress={() => sourcePickerOpen.set(true)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 999,
                      backgroundColor: appTheme().colors.surfaceMuted,
                      borderWidth: 1,
                      borderColor: appTheme().colors.border,
                    }}
                  >
                    <TokenAvatar identity={sendAsset().trim() || "XLM"} size={24} />
                    <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                      {sendAsset().split(":")[0] || "XLM"}
                    </Text>
                    <AppIcon name="chevronDown" size={14} color={appTheme().colors.textSecondary} />
                  </Button>
                }
              />

              {/* Centered circular Flip button */}
              <View style={{ alignItems: "center", marginVertical: -2 }}>
                <Button
                  accessibilityLabel={t("swap.flipDirection")}
                  onPress={flipDirection}
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 20,
                    backgroundColor: appTheme().colors.surface,
                    borderWidth: 1,
                    borderColor: appTheme().colors.border,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <AppIcon name="arrowDownUp" size={16} color={appTheme().colors.textPrimary} strokeWidth={2} />
                </Button>
              </View>

              {/* Bottom paired AmountHeroBox: You receive */}
              <AmountHeroBox
                label={t("swap.youReceive")}
                accessibilityLabel={t("swap.youReceive")}
                readOnlyDisplay={
                  quote()?.quotes[0]?.destinationAmount
                    ? formatDisplayAmount(quote()!.quotes[0]!.destinationAmount)
                    : "0"
                }
                trailing={
                  <Button
                    accessibilityLabel={t("swap.selectAsset")}
                    onPress={() => {
                      pickerQuery.set("");
                      customInput.set(destAsset());
                      pickerOpen.set(true);
                      if (assetCatalog().length === 0) {
                        void fetchAssetCatalog(false).catch(() => {});
                      }
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 999,
                      backgroundColor: destAsset().trim()
                        ? appTheme().colors.surfaceMuted
                        : appTheme().colors.actionPrimarySubtle,
                      borderWidth: 1,
                      borderColor: destAsset().trim()
                        ? appTheme().colors.border
                        : appTheme().colors.actionPrimary,
                    }}
                  >
                    <If
                      when={destAsset().trim().length > 0}
                      else={<AppIcon name="layers" size={16} color={appTheme().colors.actionPrimary} />}
                    >
                      <TokenAvatar identity={destAsset().trim()} size={24} />
                    </If>
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "700",
                        color: destAsset().trim() ? appTheme().colors.textPrimary : appTheme().colors.actionPrimary,
                      }}
                    >
                      {destAsset().trim() ? destAsset().split(":")[0] : t("swap.selectAsset")}
                    </Text>
                    <AppIcon name="chevronDown" size={14} color={appTheme().colors.textSecondary} />
                  </Button>
                }
              />

              {/* Compact Slippage Tolerance Bar */}
              <View
                style={{
                  marginTop: 8,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: appTheme().colors.separatorSubtle,
                  backgroundColor: appTheme().colors.surface,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                  {t("swap.slippage")}
                </Text>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <SelectableChip label="0.5%" selected={slippageBps() === 50} onPress={() => slippageBps.set(50)} />
                  <SelectableChip label="1%" selected={slippageBps() === 100} onPress={() => slippageBps.set(100)} />
                  <SelectableChip label="2%" selected={slippageBps() === 200} onPress={() => slippageBps.set(200)} />
                </View>
              </View>
            </View>
          </If>

          <If when={!swapPrep() ? quote() : null}>
            {(q) => (
              <ReviewDetails
                title={t("swap.quoteTitle")}
                rows={[
                  { label: t("swap.estimated"), value: q().quotes[0]?.destinationAmount ?? t("common.inactive") },
                  ...(q().quotes[0] && swapQuoteRate(sendAmount(), q().quotes[0]!.destinationAmount)
                    ? [{ label: t("swap.rate"), value: `1 = ${swapQuoteRate(sendAmount(), q().quotes[0]!.destinationAmount)!}` }]
                    : []),
                  {
                    label: t("swap.minReceived", { pct: slippageBps() / 100 }),
                    value: q().quotes[0]?.destMin ?? t("swap.noPathAvailable"),
                  },
                  {
                    label: t("swap.routeHops"),
                    value: q().quotes[0] ? String(q().quotes[0]!.path.length) : "0",
                  },
                ]}
              />
            )}
          </If>

          <If when={swapPrep()}>
            {(prep) => (
              <View style={{ gap: 14 }}>
                <ReviewAssetHero
                  identity={prep().assetIdentity}
                  amount={prep().sourceAmount}
                  code={prep().assetIdentity.split(":")[0] || "XLM"}
                  label={t("swap.reviewTitle")}
                />
                <ReviewDetails
                  title={t("swap.reviewTitle")}
                  rows={[
                    { label: t("common.summary"), value: prep().review.summary },
                    { label: t("common.networkFee"), value: `${prep().review.feeXlm} XLM` },
                    { label: t("account.network"), value: prep().review.network },
                    { label: t("send.review.expires"), value: new Date(prep().authorization.expiresAtMs).toLocaleString() },
                  ]}
                />
              </View>
            )}
          </If>
              </View>
            }
          >
            {(tr) => (
              <TransactionResult
                title={tr().title}
                summary={tr().summary}
                hash={tr().res.hash}
                ledger={tr().res.ledger}
                network={network()}
                onDone={() => {
                  txResult.set(null);
                  homeStack.pop();
                }}
              />
            )}
          </If>
          <View style={{ gap: 10, paddingTop: 6 }}>
            <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
              {t("swap.historyTitle")}
            </Text>
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              <SelectableChip label={t("swap.historyAll")} selected={histFilter() === "all"} onPress={() => histFilter.set("all")} />
              <SelectableChip label={t("swap.historySuccess")} selected={histFilter() === "successful"} onPress={() => histFilter.set("successful")} />
              <SelectableChip label={t("swap.historyFailed")} selected={histFilter() === "failed"} onPress={() => histFilter.set("failed")} />
              <SelectableChip label={t("swap.historyPending")} selected={histFilter() === "pending"} onPress={() => histFilter.set("pending")} />
            </View>
            <If
              when={swapHistoryRows().length > 0}
              else={
                <Text style={{ fontSize: 13, color: appTheme().colors.textTertiary }}>
                  {t("swap.historyEmpty")}
                </Text>
              }
            >
              <GroupedCard>
                <Each of={swapHistoryRows()} key={(r) => r.key}>
                  {(row, idx) => (
                    <ListRow
                      title={row().title}
                      subtitle={row().subtitle}
                      value={row().status}
                      last={idx() === swapHistoryRows().length - 1}
                    />
                  )}
                </Each>
              </GroupedCard>
            </If>
          </View>
            </View>
          </If>
        </View>
      </Scroll>

      {/* Sticky bottom CTA bar (1:1 with ref-mobile SwapPreviewScreen) */}
      <If when={!swapSelectSourceMode() && !txResult()}>
        <StickyBottomBar>
          <If when={!swapPrep() && !quote()}>
            <FresnicaButton
              label={busy() ? t("swap.quoting") : t("swap.getQuote")}
              icon="arrowLeftRight"
              disabled={busy()}
              onPress={() => void handleQuote()}
            />
          </If>
          <If when={!swapPrep() && quote() !== null}>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <FresnicaButton
                  label={busy() ? t("swap.quoting") : t("swap.getQuote")}
                  variant="secondary"
                  disabled={busy()}
                  onPress={() => void handleQuote()}
                />
              </View>
              <View style={{ flex: 1 }}>
                <FresnicaButton
                  label={t("swap.prepareSwap")}
                  disabled={busy() || !quote()?.quotes[0]}
                  onPress={() => void handlePrepare()}
                />
              </View>
            </View>
          </If>
          <If when={swapPrep() !== null}>
            <View style={{ gap: 8 }}>
              <FresnicaButton
                label={t("passphrase.review.continue")}
                icon="shieldCheck"
                disabled={busy() || !authorization.canConfirm()}
                onPress={authorization.confirm}
              />
              <If when={authorization.canOfferPassphrase()}>
                <FresnicaButton
                  label={t("session.usePassphrase")}
                  variant="secondary"
                  onPress={authorization.openPassphrase}
                />
              </If>
            </View>
          </If>
        </StickyBottomBar>
      </If>

      <TransactionAuthorizationSheet {...authorization.sheet} />

      <BottomSheet open={sourcePickerOpen()} title={t("swap.chooseSourceTitle")} onClose={() => sourcePickerOpen.set(false)}>
        <GroupedCard>
          <Each of={heldSources()} key={(s) => s.identity}>
            {(src, idx) => (
              <ListRow
                leading={<TokenAvatar identity={src().identity} size={34} />}
                title={src().code}
                subtitle={src().issuer ? shortAddress(src().issuer) : "Stellar Lumens"}
                value={`${formatDisplayAmount(src().balance)} ${src().code}`}
                selected={sendAsset() === src().identity}
                last={idx() === heldSources().length - 1}
                onPress={() => {
                  sendAsset.set(src().identity);
                  quote.set(null);
                  swapPrep.set(null);
                  sourcePickerOpen.set(false);
                }}
              />
            )}
          </Each>
        </GroupedCard>
      </BottomSheet>

            <BottomSheet open={pickerOpen()} title={t("swap.selectAsset")} onClose={() => pickerOpen.set(false)}>
        <SearchBar
          value={pickerQuery()}
          placeholder={t("swap.searchAsset")}
          onChange={(v) => pickerQuery.set(v)}
        />
        <GroupedCard>
          <Each of={pickerOptions()} key={(opt) => opt.identity}>
            {(opt) => (
              <ListRow
                leading={<TokenAvatar identity={opt().identity} size={34} />}
                title={opt().label}
                subtitle={opt().subtitle}
                selected={destAsset() === opt().identity}
                onPress={() => {
                  destAsset.set(opt().identity);
                  quote.set(null);
                  swapPrep.set(null);
                  pickerOpen.set(false);
                }}
              />
            )}
          </Each>
        </GroupedCard>
        <FieldInput
          label={t("swap.customAsset")}
          placeholder="USDC:G..."
          value={customInput()}
          onChange={(v) => customInput.set(v)}
        />
        <FresnicaButton
          label={t("common.done")}
          variant="secondary"
          disabled={!customInput().trim()}
          onPress={() => {
            destAsset.set(customInput().trim());
            quote.set(null);
            swapPrep.set(null);
            pickerOpen.set(false);
          }}
        />
      </BottomSheet>
    </View>
  );
}
