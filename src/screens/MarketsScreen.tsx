import { t } from "../i18n";
import type { ReviewAuthorizationStamp } from "../core/reviewAuthorization";
import {
  bindReviewAuthorization, createTransactionAuthorization, signingReviewContext,
  TransactionAuthorizationSheet,
} from "../ui/TransactionAuthorization";
import { Clipboard, Scroll, Text, View, signal, effect, cleanup, lifecycle } from "nsh";
import { offerDisplayPrice } from "../core/ref/offerDisplayPrice";
import { rationalPrice } from "../core/ref/offerPolicy";
import { homeStack, activeTab } from "../state/navigation";
import {
  appTheme,
  canUseBiometricTxSigning,
  fetchPairTrades,
  inspectContractAbi,
  loadOrderBook,
  ledgerReadRevision,
  ledgerReadScopeKey,
  isSupersededLedgerRead,
  network,
  prepareOfferOp,
  signSep53Message,
  signSep53WithBiometrics,
  statusBanner,
  submitOfferOp,
  submitOfferWithBiometrics,
  showNetworkBadge,
  networkBadgeLabel,
} from "../state/wallet";
import type {
  ContractInterfaceInfo,
  OfferReview,
  NetworkId,
  OrderBookSnapshot,
  PairTradesSnapshot,
  Sep53SignatureResult,
  SubmitResult,
} from "../types";
import {
  AppIcon,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  ListRow,
  ReviewDetails,
  SectionTitle,
  SegmentedControl,
  SelectableChip,
  SettingsIconTile,
  StatusPill,
  SubpageHeader,
  TransactionResult,
} from "../ui/components";

type ToolTab = "sdex" | "soroban" | "sep53";

export function MarketsScreen() {
  const toolTab = signal<ToolTab>("sdex");
  const baseAsset = signal("XLM");
  const counterAsset = signal("");
  const offerSide = signal<"buy" | "sell">("sell");
  const offerAmount = signal("5");
  const offerPrice = signal("0.2");
  const orderBook = signal<OrderBookSnapshot | null>(null);
  const pairTrades = signal<PairTradesSnapshot | null>(null);
  const offerPrep = signal<{
    prepId: string; review: OfferReview; authorization: ReviewAuthorizationStamp;
    normalizedPrice: string | null; reviewedNetwork: NetworkId;
  } | null>(null);
  let offerDraftRevision = 0;
  const invalidateOfferDraft = () => {
    offerDraftRevision += 1;
    offerPrep.set(null);
  };

  const contractId = signal("");
  const contractInfo = signal<ContractInterfaceInfo | null>(null);

  const sep53Message = signal("");
  const sep53Result = signal<Sep53SignatureResult | null>(null);

  const passcode = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const outputMsg = signal<string | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult; network: NetworkId } | null>(null);

  const isMainnetLocked = () => false;

  const marketKey=()=>JSON.stringify([ledgerReadScopeKey(),baseAsset().trim(),counterAsset().trim()]);
  let bookTicket=0,tradesTicket=0,bookManual=0,tradesManual=0,disposed=false,wantsBook=false,wantsTrades=false;
  const handleLoadOrderBook=async(silent=false)=>{
    wantsBook=true;
    const key=marketKey(), ticket=++bookTicket;
    if(!silent){bookManual=ticket;errMsg.set(null);busy.set(true);}
    try{
      const value=await loadOrderBook(baseAsset(),counterAsset());
      if(!disposed && ticket===bookTicket && marketKey()===key) orderBook.set(value);
    }catch(err){
      if(!silent && !disposed && ticket===bookTicket && marketKey()===key && !isSupersededLedgerRead(err)) errMsg.set(err instanceof Error?err.message:String(err));
    }finally{if(!silent && bookManual===ticket && !disposed){bookManual=0;busy.set(false);}}
  };
  const handleLoadTrades=async(silent=false)=>{
    wantsTrades=true;
    const key=marketKey(), ticket=++tradesTicket;
    if(!silent){tradesManual=ticket;errMsg.set(null);busy.set(true);}
    try{
      const value=await fetchPairTrades(baseAsset(),counterAsset());
      if(!disposed && ticket===tradesTicket && marketKey()===key) pairTrades.set(value);
    }catch(err){
      if(!silent && !disposed && ticket===tradesTicket && marketKey()===key && !isSupersededLedgerRead(err))errMsg.set(err instanceof Error?err.message:String(err));
    }finally{if(!silent && tradesManual===ticket && !disposed){tradesManual=0;busy.set(false);}}
  };
  let previousMarketKey="", previousRevision=-1, refreshPending=false;
  effect(()=>{
    const key=marketKey(), rev=ledgerReadRevision();
    const visible=activeTab()==="home" && homeStack.routes().at(-1)==="markets" && toolTab()==="sdex" && lifecycle()==="active";
    const scopeChanged=key!==previousMarketKey, dirty=rev!==previousRevision;
    previousMarketKey=key;previousRevision=rev;
    if(scopeChanged){
      ++bookTicket;++tradesTicket;
      refreshPending=false;
      queueMicrotask(()=>{if(!disposed && marketKey()===key){orderBook.set(null);pairTrades.set(null);}});
    }
    if(dirty && !scopeChanged)refreshPending=true;
    if(visible && refreshPending && !busy()){
      refreshPending=false;
      queueMicrotask(()=>{
        if(disposed || marketKey()!==key)return;
        if(wantsBook)void handleLoadOrderBook(true);
        if(wantsTrades)void handleLoadTrades(true);
      });
    }
  });
  cleanup(()=>{disposed=true;++bookTicket;++tradesTicket;});

  const handlePrepareOffer = async () => {
    const scope = signingReviewContext("markets");
    if (!scope || busy() || toolTab() !== "sdex") return;
    errMsg.set(null);
    txResult.set(null);
    invalidateOfferDraft();
    const revision = offerDraftRevision;
    const reviewedNetwork = network();
    const [side, base, counter, amount, price] = [offerSide(), baseAsset(), counterAsset(), offerAmount(), offerPrice()] as const;
    if (isMainnetLocked()) {
      errMsg.set(t("common.mainnetLocked"));
      return;
    }
    busy.set(true);
    try {
      const prep = await prepareOfferOp(side, base, counter, amount, price);
      if (revision !== offerDraftRevision || toolTab() !== "sdex") return;
      const authorization = bindReviewAuthorization("markets", scope, prep.review);
      if (!authorization) throw new Error(t("passphrase.review.expired"));
      let normalizedPrice: string | null = null;
      try {
        normalizedPrice = offerDisplayPrice(rationalPrice(price), base.split(":")[0] ?? "BASE", counter.split(":")[0] ?? "QUOTE");
      } catch { /* The native review remains the authority for an invalid display conversion. */ }
      offerPrep.set({ ...prep, authorization, normalizedPrice, reviewedNetwork });
    } catch (err) {
      if (revision === offerDraftRevision && signingReviewContext("markets") === scope) {
        errMsg.set(err instanceof Error ? err.message : String(err));
      }
    } finally {
      busy.set(false);
    }
  };

  const showOfferSubmission = (prep: NonNullable<ReturnType<typeof offerPrep>>, res: SubmitResult) => {
    if (offerPrep() !== prep || signingReviewContext("markets") !== prep.authorization.scope) return;
    offerPrep.set(null);
    txResult.set({ title: t("markets.offerSubmitted"), summary: prep.review.summary, res, network: prep.reviewedNetwork });
  };
  const offerAuthorization = createTransactionAuthorization({
    route: "markets",
    review: offerPrep,
    setBusy: (value) => busy.set(value),
    error: errMsg,
    setError: (value) => errMsg.set(value),
    retire: () => offerPrep.set(null),
    useBiometrics: async (prep, attempt) => {
      showOfferSubmission(prep, await submitOfferWithBiometrics(prep.prepId, prep.review.summary, attempt));
    },
    usePassphrase: async (prep, passphrase) => {
      showOfferSubmission(prep, await submitOfferOp(prep.prepId, passphrase, prep.review.summary));
    },
  });

  const handleInspectContract = async () => {
    errMsg.set(null);
    busy.set(true);
    try {
      contractInfo.set(await inspectContractAbi(contractId()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSignSep53 = () => {
    errMsg.set(null);
    outputMsg.set(null);
    try {
      const sig = signSep53Message(sep53Message(), passcode());
      passcode.set("");
      sep53Result.set(sig);
      outputMsg.set(`SEP-53 signature: ${sig.signature}`);
    } catch (err) {
      passcode.set("");
      errMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSignSep53Bio = async () => {
    errMsg.set(null);
    outputMsg.set(null);
    try {
      const sig = await signSep53WithBiometrics(sep53Message());
      sep53Result.set(sig);
      outputMsg.set(`SEP-53 signature: ${sig.signature}`);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("markets.title")}
        subtitle="SDEX · Soroban · SEP-53"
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
          <SegmentedControl
            options={[
              { id: "sdex", label: "SDEX" },
              { id: "soroban", label: "Soroban" },
              { id: "sep53", label: "SEP-53" },
            ]}
            selected={toolTab()}
            onSelect={(next) => {
              if (toolTab() !== next) invalidateOfferDraft();
              toolTab.set(next);
              errMsg.set(null);
              outputMsg.set(null);
            }}
          />

          <If when={txResult()}>
            {(tr) => (
              <TransactionResult
                title={tr().title}
                summary={tr().summary}
                hash={tr().res.hash}
                status={tr().res.status}
                ledger={tr().res.ledger}
                network={tr().network}
                onDone={() => txResult.set(null)}
              />
            )}
          </If>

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

          <If when={toolTab() === "sdex"}>
            <View style={{ gap: 14 }}>
              <FresnicaCard gap={12}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <SettingsIconTile name="trendingUp" />
                  <SectionTitle
                    title={t("markets.dexPairTitle")}
                    subtitle={t("markets.dexPairSubtitle")}
                  />
                </View>
                <FieldInput label={t("markets.baseAsset")} placeholder="XLM" value={baseAsset()} onChange={(v) => { baseAsset.set(v); invalidateOfferDraft(); }} />
                <FieldInput
                  label={t("markets.counterAsset")}
                  placeholder="USDC:G..."
                  value={counterAsset()}
                  onChange={(v) => { counterAsset.set(v); invalidateOfferDraft(); }}
                />
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <SelectableChip label={t("markets.buy")} selected={offerSide() === "buy"} onPress={() => { offerSide.set("buy"); invalidateOfferDraft(); }} />
                  <SelectableChip label={t("markets.sell")} selected={offerSide() === "sell"} onPress={() => { offerSide.set("sell"); invalidateOfferDraft(); }} />
                  <FresnicaButton
                    label={t("markets.orderBook")}
                    variant="secondary"
                    compact={true}
                    onPress={() => void handleLoadOrderBook()}
                  />
                  <FresnicaButton
                    label={t("markets.recentTrades")}
                    variant="secondary"
                    compact={true}
                    onPress={() => void handleLoadTrades()}
                  />
                </View>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <FieldInput label={t("markets.offerAmount")} placeholder="5" value={offerAmount()} onChange={(v) => { offerAmount.set(v); invalidateOfferDraft(); }} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <FieldInput label={t("markets.offerPrice")} placeholder="0.2" value={offerPrice()} onChange={(v) => { offerPrice.set(v); invalidateOfferDraft(); }} />
                  </View>
                </View>
                <FresnicaButton
                  label={t("markets.prepareOffer")}
                  icon="trendingUp"
                  disabled={busy()}
                  onPress={() => void handlePrepareOffer()}
                />
              </FresnicaCard>

              <If when={orderBook()}>
                {(ob) => (
                  <FresnicaCard gap={10}>
                    <SectionTitle
                      title={`${ob().base.split(":")[0]} / ${ob().counter.split(":")[0]}`}
                      subtitle={t("markets.orderBookSummary", { bids: ob().bids.length, asks: ob().asks.length })}
                    />
                    <View style={{ flexDirection: "row", gap: 10 }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={{ fontSize: 11, fontWeight: "700", color: appTheme().colors.positive }}>
                          BIDS (PRICE · AMT)
                        </Text>
                        <Each of={ob().bids.slice(0, 5)} key={(lvl) => `b-${lvl.price}-${lvl.amount}`}>
                          {(lvl) => (
                            <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 2 }}>
                              <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.positive }}>
                                {lvl().price}
                              </Text>
                              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                                {lvl().amount}
                              </Text>
                            </View>
                          )}
                        </Each>
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={{ fontSize: 11, fontWeight: "700", color: appTheme().colors.negative }}>
                          ASKS (PRICE · AMT)
                        </Text>
                        <Each of={ob().asks.slice(0, 5)} key={(lvl) => `a-${lvl.price}-${lvl.amount}`}>
                          {(lvl) => (
                            <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 2 }}>
                              <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.negative }}>
                                {lvl().price}
                              </Text>
                              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                                {lvl().amount}
                              </Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </View>
                  </FresnicaCard>
                )}
              </If>

              <If when={pairTrades()}>
                {(pt) => (
                  <FresnicaCard gap={8}>
                    <SectionTitle
                      title={t("markets.recentTradesTitle")}
                      subtitle={t("markets.recentTradesSummary", { count: pt().trades.length })}
                    />
                    <Each of={pt().trades.slice(0, 5)} key={(tr) => tr.id ?? `${tr.ledger_close_time}-${tr.base_amount}`}>
                      {(tr) => (
                        <View
                          style={{
                            flexDirection: "row",
                            justifyContent: "space-between",
                            paddingVertical: 6,
                            borderTopWidth: 1,
                            borderTopColor: appTheme().colors.separatorSubtle,
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                            {`${tr().base_amount ?? "-"} -> ${tr().counter_amount ?? "-"}`}
                          </Text>
                          <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                            {tr().price ? `@ ${tr().price}` : ""}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </FresnicaCard>
                )}
              </If>

              <If when={offerPrep()}>
                {(prep) => (
                  <View style={{ gap: 12 }}>
                    <ReviewDetails
                      title={t("markets.offerReview")}
                      rows={[
                        { label: t("common.summary"), value: prep().review.summary },
                        ...(prep().normalizedPrice ? [{ label: t("markets.normalizedPrice"), value: prep().normalizedPrice! }] : []),
                        { label: t("send.review.expires"), value: new Date(prep().authorization.expiresAtMs).toLocaleString() },
                        { label: t("common.networkFee"), value: `${prep().review.feeXlm} XLM` },
                        { label: t("account.network"), value: prep().review.network },
                      ]}
                    />
                    <FresnicaButton
                      label={t("passphrase.review.continue")}
                      icon="shieldCheck"
                      disabled={busy() || isMainnetLocked() || !offerAuthorization.canConfirm()}
                      onPress={offerAuthorization.confirm}
                    />
                    <If when={offerAuthorization.canOfferPassphrase()}>
                      <FresnicaButton
                        label={t("session.usePassphrase")}
                        variant="secondary"
                        onPress={offerAuthorization.openPassphrase}
                      />
                    </If>
                  </View>
                )}
              </If>
            </View>
          </If>

          <If when={toolTab() === "soroban"}>
            <View style={{ gap: 14 }}>
              <FresnicaCard gap={12}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <SettingsIconTile name="layers" />
                  <SectionTitle
                    title={t("markets.abiTitle")}
                    subtitle={t("markets.abiSubtitle")}
                  />
                </View>
                <FieldInput
                  label={t("assets.contractIdLabel")}
                  placeholder="C..."
                  value={contractId()}
                  onChange={(v) => contractId.set(v)}
                />
                <FresnicaButton
                  label={t("markets.inspectAbi")}
                  icon="search"
                  variant="secondary"
                  disabled={busy()}
                  onPress={() => void handleInspectContract()}
                />
              </FresnicaCard>

              <If when={contractInfo()}>
                {(info) => (
                  <View style={{ gap: 10 }}>
                    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary, paddingHorizontal: 4 }}>
                      {`Functions (${info().functions.length}): ${info().functions.map((f) => f.name).join(", ")}`}
                    </Text>
                    <If when={info().functions.length > 0}>
                      <GroupedCard>
                        <Each of={info().functions} key={(f) => f.name}>
                          {(fn) => (
                            <ListRow
                              leading={<SettingsIconTile name="hash" />}
                              title={fn().name}
                              subtitle={fn().outputs.length > 0 ? t("markets.returns", { outputs: fn().outputs.join(", ") }) : t("markets.voidReturn")}
                            />
                          )}
                        </Each>
                      </GroupedCard>
                    </If>
                  </View>
                )}
              </If>
            </View>
          </If>

          <If when={toolTab() === "sep53"}>
            <View style={{ gap: 14 }}>
              <FresnicaCard gap={12}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <SettingsIconTile name="keyRound" />
                  <SectionTitle
                    title={t("markets.sep53Title")}
                    subtitle={t("markets.sep53Subtitle")}
                  />
                </View>
                <FieldInput
                  label={t("markets.messageToSign")}
                  placeholder={t("markets.challengePlaceholder")}
                  value={sep53Message()}
                  onChange={(v) => sep53Message.set(v)}
                />
                <FieldInput
                  label={t("common.signingPasscode")}
                  placeholder={t("common.enterWalletPasscode")}
                  value={passcode()}
                  masked={true}
                  onChange={(v) => passcode.set(v)}
                />
                <FresnicaButton
                  label={t("markets.signSep53")}
                  icon="keyRound"
                  onPress={handleSignSep53}
                />
                <If when={canUseBiometricTxSigning()}>
                  <FresnicaButton
                    label={t("markets.signSep53Bio")}
                    icon="fingerprint"
                    variant="secondary"
                    onPress={() => void handleSignSep53Bio()}
                  />
                </If>
              </FresnicaCard>

              <If when={outputMsg()}>
                {(out) => (
                  <FresnicaCard gap={10}>
                    <View
                      style={{
                        padding: 12,
                        borderRadius: 12,
                        backgroundColor: appTheme().colors.surfaceMuted,
                        gap: 6,
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.incoming }}>
                        {out()}
                      </Text>
                      <If when={sep53Result()}>
                        {(r) => (
                          <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                            {`Signer: ${r().signerPublicKey}`}
                          </Text>
                        )}
                      </If>
                    </View>
                    <If when={sep53Result()}>
                      {(r) => (
                        <FresnicaButton
                          label={t("markets.copySignature")}
                          icon="copy"
                          variant="secondary"
                          compact={true}
                          onPress={() => {
                            void Clipboard.writeText(r().signature);
                            statusBanner.set(t("markets.copiedSignature"));
                          }}
                        />
                      )}
                    </If>
                  </FresnicaCard>
                )}
              </If>
            </View>
          </If>
        </View>
      </Scroll>
      <TransactionAuthorizationSheet {...offerAuthorization.sheet} />
    </View>
  );
}
