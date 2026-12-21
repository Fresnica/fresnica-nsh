import { Scroll, Text, View, computed, effect, signal } from "nsh";
import { swapQuoteRate } from "../core/ref/swapDisplay";
import { Button } from "nsh/base";
import { t } from "../i18n";
import { homeStack, swapPrefillAsset, swapSelectSourceMode } from "../state/navigation";
import {
  appTheme,
  assetCatalog,
  balanceSnapshot,
  canUseBiometricTxSigning,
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
  AppIcon,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  ListRow,
  ReviewDetails,
  SearchBar,
  SelectableChip,
  StatusPill,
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
  const swapPrep = signal<{ prepId: string; review: CustomTxReview } | null>(null);
  const passcode = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);
  const pickerOpen = signal(false);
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
    const q = quote();
    if (!q) return;
    errMsg.set(null);
    txResult.set(null);
    // Mainnet & Testnet submissions both allowed (aligned with official Fresnica Mobile)
    busy.set(true);
    try {
      const best = q.quotes[0];
      if (!best) throw new Error(t("swap.noPathError"));
      swapPrep.set(await prepareSwapOp(sendAsset(), sendAmount(), destAsset(), best.destMin, best.path));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmit = async () => {
    const prep = swapPrep();
    if (!prep) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const res = await submitCustomTxOp(prep.prepId, passcode(), "swap", prep.review.summary);
      passcode.set("");
      swapPrep.set(null);
      txResult.set({ title: t("swap.submitted"), summary: prep.review.summary, res });
    } catch (err) {
      passcode.set("");
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitBio = async () => {
    const prep = swapPrep();
    if (!prep) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const res = await submitCustomTxWithBiometrics(prep.prepId, "swap", prep.review.summary);
      swapPrep.set(null);
      txResult.set({ title: t("swap.submitted"), summary: prep.review.summary, res });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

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

          <FresnicaCard gap={12}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <TokenAvatar identity={sendAsset().trim() || "XLM"} size={30} />
                <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                  {t("swap.youPay")}
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {sendAsset().split(":")[0] || "XLM"}
              </Text>
            </View>

            <If when={(balanceSnapshot()?.assets.length ?? 0) > 0}>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <Each of={balanceSnapshot()!.assets.filter((a) => !a.identity.startsWith("LP:"))} key={(a) => a.identity}>
                  {(a) => (
                    <SelectableChip
                      label={a().identity.split(":")[0] ?? a().identity}
                      selected={sendAsset() === a().identity}
                      onPress={() => sendAsset.set(a().identity)}
                    />
                  )}
                </Each>
              </View>
            </If>

            <FieldInput label={t("swap.sendAsset")} placeholder="XLM" value={sendAsset()} onChange={(v) => sendAsset.set(v)} />
            <FieldInput label={t("swap.sendAmount")} placeholder="10" value={sendAmount()} onChange={(v) => sendAmount.set(v)} />

            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 2 }}>
              <View style={{ flex: 1, height: 1, backgroundColor: appTheme().colors.separatorSubtle }} />
              <Button
                accessibilityLabel={t("swap.flipDirection")}
                onPress={flipDirection}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  backgroundColor: appTheme().colors.surfaceMuted,
                  borderWidth: 1,
                  borderColor: appTheme().colors.border,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <AppIcon name="arrowDownUp" size={16} color={appTheme().colors.textPrimary} strokeWidth={2} />
              </Button>
              <View style={{ flex: 1, height: 1, backgroundColor: appTheme().colors.separatorSubtle }} />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <If
                  when={destAsset().trim().length > 0}
                  else={
                    <View
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 15,
                        backgroundColor: appTheme().colors.actionPrimarySubtle,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <AppIcon name="layers" size={15} color={appTheme().colors.actionPrimary} />
                    </View>
                  }
                >
                  <TokenAvatar identity={destAsset().trim()} size={30} />
                </If>
                <Text style={{ fontSize: 14, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                  {t("swap.youReceive")}
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {destAsset().trim() ? destAsset().split(":")[0] : t("swap.selectAsset")}
              </Text>
            </View>

            <FresnicaButton
              label={destAsset().trim() ? t("swap.changeAsset", { code: destAsset().split(":")[0] }) : t("swap.selectAsset")}
              variant="secondary"
              icon="layers"
              onPress={() => {
                pickerQuery.set("");
                customInput.set(destAsset());
                pickerOpen.set(true);
                if (assetCatalog().length === 0) {
                  void fetchAssetCatalog(false).catch(() => {});
                }
              }}
            />

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                {t("swap.slippage")}
              </Text>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <SelectableChip label="0.5%" selected={slippageBps() === 50} onPress={() => slippageBps.set(50)} />
                <SelectableChip label="1%" selected={slippageBps() === 100} onPress={() => slippageBps.set(100)} />
                <SelectableChip label="2%" selected={slippageBps() === 200} onPress={() => slippageBps.set(200)} />
              </View>
            </View>

            <FresnicaButton
              label={busy() ? t("swap.quoting") : t("swap.getQuote")}
              icon="arrowLeftRight"
              variant="secondary"
              disabled={busy()}
              onPress={() => void handleQuote()}
            />
          </FresnicaCard>

          <If when={quote()}>
            {(q) => (
              <View style={{ gap: 12 }}>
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
                <FresnicaButton
                  label={t("swap.prepareSwap")}
                  icon="arrowLeftRight"
                  disabled={busy() || !q().quotes[0]}
                  onPress={() => void handlePrepare()}
                />
              </View>
            )}
          </If>

          <If when={swapPrep()}>
            {(prep) => (
              <View style={{ gap: 12 }}>
                <ReviewDetails
                  title={t("swap.reviewTitle")}
                  rows={[
                    { label: t("common.summary"), value: prep().review.summary },
                    { label: t("common.networkFee"), value: `${prep().review.feeXlm} XLM` },
                    { label: t("account.network"), value: prep().review.network },
                  ]}
                />
                <FresnicaCard gap={10}>
                  <FieldInput
                    label={t("common.signingPasscode")}
                    placeholder={t("common.enterWalletPasscode")}
                    value={passcode()}
                    masked={true}
                    onChange={(v) => passcode.set(v)}
                  />
                  <FresnicaButton
                    label={t("swap.signSubmit")}
                    icon="shieldCheck"
                    disabled={busy() || !selectedWallet()?.protected}
                    onPress={() => void handleSubmit()}
                  />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton
                      label={t("swap.signBio")}
                      icon="fingerprint"
                      variant="secondary"
                      disabled={busy()}
                      onPress={() => void handleSubmitBio()}
                    />
                  </If>
                </FresnicaCard>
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
