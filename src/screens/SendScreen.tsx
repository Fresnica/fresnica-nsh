import {paymentOperationLabel,paymentResultSummary} from "../core/swapReviewPresentation";
import { Share } from "nsh-extra";
import { Scroll, Text, View, cleanup, effect, lifecycle, signal } from "nsh";
import { Button } from "nsh/base";
import { t, tFmt } from "../i18n";
import { reviewAuthorizationRemaining, type ReviewAuthorizationStamp } from "../core/reviewAuthorization";
import { validatePaymentMemo } from "../core/history/historyMemoValidation";
import {
  bindReviewAuthorization, createTransactionAuthorization, signingReviewContext,
  TransactionAuthorizationSheet,
} from "../ui/TransactionAuthorization";
import { resolveRequestSendPrefill } from "../core/requestSendPrefill";
import { parseStroopsExact } from "../core/nativeBalanceBreakdown";
import { acceptedRequestSendPrefill, homeStack, sendPrefillAsset, sendPrefillUri } from "../state/navigation";
import {
  appTheme,
  addContact,
  fetchSendAvailability,
  ledgerReadRevision, ledgerRetirement, sendLedgerReadable,
  type SendAvailability,
  ledgerReadScopeKey,
  refreshHorizon,
  wallets,
  balanceSnapshot,
  contacts,
  discreetMode,
  estimateFiat,
  fiatCurrency,
  formatFiatDisplay,
  freshXlmQuote,
  network,
  parseSep7Uri,
  preparePaymentOp,
  selectWallet,
  selectedWallet,
  shortAddress,
  submitPaymentOp,
  submitPaymentWithBiometrics,
  visibleWallets,
  walletDisplayName,
  walletSigningEpoch,
  showNetworkBadge,
  networkBadgeLabel,
} from "../state/wallet";
import type { BalanceSnapshot, PaymentMemoType, PaymentReview, SubmitResult } from "../types";
import { contactFromPaymentReview, contactMatchesReview, contactMemoType, SendAccountPicker } from "../ui/SendAccountPicker";
import { QrScannerSheet } from "../ui/QrScannerSheet";
import {
  AccountIdentityCard,
  AmountHeroBox,
  AppIcon,
  BottomSheet,
  GroupedCard,
  ListRow,
  PublicAddressField,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ReviewAssetHero,
  ReviewDetails,
  SectionTitle,
  SelectableChip,
  StatusPill,
  StickyBottomBar,
  SubpageHeader,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";

// The ledger coordinator already clears/retire scopes on wallet/node switches.
export function currentSendBalance(snapshot: BalanceSnapshot | null, address: string | undefined, endpoint: string, asset: string, loading: boolean): BalanceSnapshot | null {
  if (loading || !address || !snapshot?.exists || snapshot.fromCache ||
      snapshot.accountState?.address !== address || snapshot.primaryEndpoint !== endpoint ||
      snapshot.servedEndpoint !== endpoint || !snapshot.fetchedAtMs) return null;
  if (asset !== "XLM") {
    const [code, issuer] = asset.split(":");
    const line = snapshot.accountState.balances.find(b => b.kind === "credit" && b.code === code && b.issuer === issuer);
    if (!line || line.kind !== "credit" || !line.isAuthorized || !snapshot.assets.some(b => b.identity === asset)) return null;
  }
  return snapshot;
}

export function SendScreen() {
  const paymentAsset = signal("XLM");
  const destination = signal("");
  const amount = signal("");
  const memoType = signal<PaymentMemoType>("none");
  const memo = signal("");
  let pickedRecipientAddress: string | undefined;
  let paymentRequestNetwork: ReturnType<typeof network> | undefined;
  const requestMessage = signal("");
  let assetPinned=false;
  const selectAsset=(identity:string)=>{
    assetPinned=true;
    if(identity!==paymentAsset()){
      amount.set("");
      requestMessage.set("");
      paymentAsset.set(identity);
    }
  };
  const scannerOpen = signal(false);
  const busy = signal(false);
  const reviewError = signal<string | null>(null);
  const paymentPrep = signal<{ prepId: string; review: PaymentReview; authorization: ReviewAuthorizationStamp; assetIdentity: string } | null>(null);
  const inspectedParty = signal<{ prepId: string; role: "from" | "to" } | null>(null);
  const addContactReview = signal<string | null>(null);
  const contactName = signal("");
  const closeParty = () => { inspectedParty.set(null); addContactReview.set(null); contactName.set(""); };
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);
  const step = signal<"details" | "recipient">("details");
  const assetPickerOpen = signal(false);
  const customAssetDraft = signal("");
  const recipientPickerOpen = signal(false);
  const payerPickerOpen = signal(false);

  const partyDetails = () => {
    const current = paymentPrep();
    const party = inspectedParty();
    if (!current || !party || party.prepId !== current.prepId ||
        signingReviewContext("send-form") !== current.authorization.scope || lifecycle() !== "active" ||
        reviewAuthorizationRemaining(current.authorization, Date.now(), performance.now()) <= 0) return null;
    return {
      prepId: current.prepId, role: party.role,
      contact: party.role === "to" ? contactFromPaymentReview(current.review) : null,
      address: party.role === "from" ? current.review.source : current.review.destination,
      memo: party.role === "to" ? current.review.memo : null,
    };
  };

  const contactCandidate = () => {
    const party = partyDetails(), candidate = party?.contact;
    return candidate && !wallets().some(w => w.address === candidate.address) &&
      !contacts().some(c => contactMatchesReview(c, candidate)) && !busy() ? candidate : null;
  };
  const availability = signal<{key:string;status:"loading"|"failed"|"ready";value?:SendAvailability}>({key:"",status:"loading"});
  const readKey=()=>JSON.stringify([ledgerReadScopeKey(),walletSigningEpoch(),paymentAsset().trim(),ledgerReadRevision(),ledgerRetirement(),sendLedgerReadable(),lifecycle(),selectedWallet()?.protected]);
  let availabilityAttempt=0, disposed=false;
  cleanup(()=>{disposed=true;++availabilityAttempt;});
  const freshAvailability=()=>{
    const value=availability();
    return sendLedgerReadable()&&value.key===readKey()&&value.status==="ready"&&lifecycle()==="active"?value.value:undefined;
  };
  const isChecking=()=>availability().key!==readKey()||availability().status==="loading";
  // A fallback belongs to the payer that supplied it. Restart at native
  // only for a blank automatic draft, never for a request or manual choice.
  let automaticPayer="";
  const refreshAvailability=async(fillMax=false)=>{
    const payer=JSON.stringify([network(),selectedWallet()?.address]);
    if(!assetPinned && !fillMax && !amount() && selectedWallet() && payer!==automaticPayer){
      automaticPayer=payer;
      if(paymentAsset()!=="XLM"){
        paymentAsset.set("XLM");
        return;
      }
    }
    const key=readKey(),asset=paymentAsset().trim(),startAmount=amount();
    const attempt=++availabilityAttempt;
    const current=()=>!disposed&&sendLedgerReadable()&&attempt===availabilityAttempt&&key===readKey()&&lifecycle()==="active";
    if(!current()||!selectedWallet()?.protected){availability.set({key,status:"failed"});return;}
    availability.set({key,status:"loading"});
    try{
      const value=await fetchSendAvailability(asset,current);
      if(!current())return;
      if(!assetPinned && !fillMax && asset==="XLM" && !startAmount && !amount() &&
          value.canPayFee && parseStroopsExact(value.maxAmount)===0n && value.fallback){
        paymentAsset.set(value.fallback);
        return;
      }
      availability.set({key,status:"ready",value});
      if(fillMax&&amount()===startAmount&&value.canPayFee)amount.set(value.maxAmount);
    }catch{if(current())availability.set({key,status:"failed"});}
  };
  let lastReadScope="";
  effect(()=>{
    const scope=ledgerReadScopeKey();
    if(!scope||scope===lastReadScope)return;
    lastReadScope=scope;
    queueMicrotask(()=>{if(scope===ledgerReadScopeKey()&&lifecycle()==="active")void refreshHorizon({force:true}).catch(()=>undefined);});
  });
  // Initial partial form, and one owner for exact account/network/asset
  // balance, ledger reserve and current fee. Retry on an authoritative
  // snapshot arrival after the node gets healthy; late replies are retired.
  let lastReadInput="";
  effect(()=>{
    const key=readKey(), observedAt=balanceSnapshot()?.fetchedAtMs;
    const input=JSON.stringify([key,observedAt]);
    if(lastReadInput===input)return;
    lastReadInput=input;
    const scheduled=++availabilityAttempt;
    queueMicrotask(()=>{if(!disposed&&scheduled===availabilityAttempt&&key===readKey())void refreshAvailability();});
  });
  const computeMaxAmount=()=>freshAvailability()?.canPayFee?freshAvailability()!.maxAmount:null;
  const canContinue=()=>{
    const value=freshAvailability(),quantity=parseStroopsExact(amount());
    if(!value?.canPayFee || quantity <= 0n) return false;
    return quantity <= parseStroopsExact(value.maxAmount);
  };

  const memoHint = (kind: PaymentMemoType): string => {
    if (kind === "text") return t("send.memoHintText");
    if (kind === "id") return t("send.memoHintId");
    if (kind === "hash") return t("send.memoHintHash");
    if (kind === "return") return t("send.memoHintReturn");
    return "";
  };

  const validateMemoClient = (): string | null => {
    const kind = memoType();
    const val = kind === "text" ? memo() : memo().trim();
    try {
      validatePaymentMemo(kind === "none" ? undefined : { type: kind, value: val });
    } catch {
      if (kind === "text") return t("send.memoErrTextLen");
      if (!val) return t("send.memoErrEmpty", { kind });
      if (kind === "id") return t("send.memoErrIdDigits");
      return t("send.memoErrHex", { kind: kind === "hash" ? t("send.memoHash") : t("send.memoReturn") });
    }
    return null;
  };

  const selectedAssetBalance = () => freshAvailability()?.maxAmount??null;

  const applyRecipient = (address: string, value?: string | null, kind: PaymentMemoType = "text") => {
    paymentRequestNetwork = undefined;
    requestMessage.set("");
    pickedRecipientAddress = value ? address : undefined;
    destination.set(address);
    memoType.set(value ? kind : "none");
    memo.set(value ?? "");
  };

  const editRecipient = (value: string) => {
    if (value.trim() !== destination()) { paymentRequestNetwork = undefined; requestMessage.set(""); }
    if (pickedRecipientAddress !== undefined && value.trim() !== pickedRecipientAddress) {
      pickedRecipientAddress = undefined;
      memoType.set("none");
      memo.set("");
    }
    destination.set(value);
  };

  const editMemoType = (kind: PaymentMemoType) => {
    if (kind === memoType()) return;
    pickedRecipientAddress = undefined;
    memoType.set(kind);
    memo.set("");
  };

  const applySep7OrAddress = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = parseSep7Uri(trimmed);
    if (parsed.kind === "address") {
      paymentRequestNetwork = undefined;
      applyRecipient(parsed.destination);
      return;
    }
    const prefill = resolveRequestSendPrefill(parsed, selectedWallet(), network(), balanceSnapshot());
    if (prefill.kind === "blocked") {
      throw new Error(t(prefill.reason === "asset-unavailable" ? "send.request.assetUnavailable" : "request.deepLink.blocked.account-ineligible"));
    }
    applyRecipient(prefill.destination, prefill.memoValue, prefill.memoType);
    amount.set(prefill.amount);
    assetPinned=true; paymentAsset.set(prefill.asset);
    requestMessage.set(prefill.message ?? "");
    paymentRequestNetwork = parsed.network;
    step.set("details");
  };

  effect(() => {
    const accepted=acceptedRequestSendPrefill();
    const preAsset = sendPrefillAsset();
    const pre = sendPrefillUri();
    if (!accepted && !preAsset && !pre) return;
    queueMicrotask(() => {
      if(accepted) {
        if(acceptedRequestSendPrefill()!==accepted)return;
        acceptedRequestSendPrefill.set(null);
        const payer=selectedWallet(),intent=accepted.intent;
        if(lifecycle()!=="active"||accepted.epoch!==walletSigningEpoch()||!payer?.protected||payer.hidden||
          payer.name!==accepted.payer.name||payer.address!==accepted.payer.address||network()!==accepted.payer.network||
          intent.kind!=="pay"||intent.network!==network()||!intent.asset||
          Date.now()>=accepted.deadline.wall||performance.now()>=accepted.deadline.mono)return;
        // A native-rechecked explicit payer can prefill while the selected
        // account's ledger reloads. Continue/Max still require live balances.
        paymentPrep.set(null);txResult.set(null);closeParty();reviewError.set(null);
        const kind:PaymentMemoType=intent.memo?(intent.memoType==="id"||intent.memoType==="hash"||intent.memoType==="return"?intent.memoType:"text"):"none";
        applyRecipient(intent.destination,intent.memo??"",kind);
        amount.set(intent.amount??"");assetPinned=true; paymentAsset.set(intent.asset);
        requestMessage.set(intent.message??"");paymentRequestNetwork=intent.network;step.set("details");
        return;
      }
      if (preAsset) {
        sendPrefillAsset.set(null);
        assetPinned=true; paymentAsset.set(preAsset);
      }
      if (pre) {
        sendPrefillUri.set(null);
        try {
          applySep7OrAddress(pre);
        } catch (err) {
          reviewError.set(err instanceof Error ? err.message : String(err));
        }
      }
    });
  });

  const handlePreparePayment = async () => {
    const scope = signingReviewContext("send-form");
    if (!scope || busy() || !canContinue()) return;
    reviewError.set(null);
    txResult.set(null);
    paymentPrep.set(null);
    // A complete manually typed URI is decoded as a draft, never submitted.
    // A pasted URI can also populate immediately, but a valid partial URI
    // reached while typing must not discard the remaining amount/memo.
    if(destination().trim().startsWith("web+stellar:")){
      try{applySep7OrAddress(destination());reviewError.set(null);}catch(err){reviewError.set(err instanceof Error?err.message:String(err));}
      return;
    }
    if(destination().includes("web+stellar:")){reviewError.set(t("request.ingress.rejected.invalid"));return;}
    if (paymentRequestNetwork !== undefined && paymentRequestNetwork !== network()) {
      reviewError.set(t("request.ingress.rejected.network"));
      return;
    }
    const memoErr = validateMemoClient();
    if (memoErr) {
      reviewError.set(memoErr);
      return;
    }
    busy.set(true);
    try {
      const assetIdentity = paymentAsset().trim() || "XLM";
      const prep = await preparePaymentOp(destination(), amount(), paymentAsset(), memoType(), memo());
      const authorization = bindReviewAuthorization("send-form", scope, prep.review);
      if (!authorization) throw new Error(t("passphrase.review.expired"));
      paymentPrep.set({ ...prep, authorization, assetIdentity });
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };


  const showSubmission = (prep: NonNullable<ReturnType<typeof paymentPrep>>, summary: string, res: SubmitResult) => {
    if (paymentPrep() !== prep || signingReviewContext("send-form") !== prep.authorization.scope) return;
    paymentPrep.set(null);
    txResult.set({ title: t("common.txSubmitted"), summary, res });
  };
  const authorization = createTransactionAuthorization({
    route: "send-form",
    review: paymentPrep,
    setBusy: (value) => busy.set(value),
    error: reviewError,
    setError: (value) => reviewError.set(value),
    retire: () => paymentPrep.set(null),
    useBiometrics: async (prep, attempt) => {
      const summary = paymentResultSummary(prep.review,t);
      const res = await submitPaymentWithBiometrics(prep.prepId, summary, attempt);
      showSubmission(prep, summary, res);
    },
    usePassphrase: async (prep, passphrase) => {
      const summary = paymentResultSummary(prep.review,t);
      const res = await submitPaymentOp(prep.prepId, passphrase, summary);
      showSubmission(prep, summary, res);
    },
  });

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={step() === "recipient" ? t("send.stepRecipient") : t("send.title")}
        onBack={() => {
          if (step() === "recipient" && !paymentPrep() && !txResult()) {
            step.set("details");
          } else {
            homeStack.pop();
          }
        }}
        trailing={
          <FresnicaButton
            label={t("common.scanQr")}
            icon="scanLine"
            variant="secondary"
            compact={true}
            onPress={() => scannerOpen.set(true)}
          />
        }
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <If when={selectedWallet()}>
            {(w) => <View style={{gap:6}}>
              <SectionTitle title={t("send.review.from")}/>
              <AccountIdentityCard presentation="field" address={w().address} name={walletDisplayName(w())}
                showAddress={!discreetMode()}
                trailing={<View style={{flexDirection:"row",alignItems:"center",gap:6}}>
                  <If when={showNetworkBadge()}><StatusPill label={networkBadgeLabel()} tone={network()==="mainnet"?"warning":"primary"}/></If>
                  <If when={visibleWallets().filter(x=>x.protected).length>1}><AppIcon name="chevronDown" size={16}/></If>
                </View>}
                onPress={visibleWallets().filter(x=>x.protected).length>1?()=>payerPickerOpen.set(true):undefined}/>
            </View>}
          </If>

          <If
            when={txResult()}
            else={
              <View style={{ gap: 14 }}>
          <If when={reviewError()}>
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

          <If when={step() === "details" && !paymentPrep()}>
            <View style={{ gap: 14 }}>
              {/* Asset Picker Row (ref-mobile AssetPicker) */}
              <Button
                accessibilityLabel={t("send.selectAsset")}
                onPress={() => {
                  customAssetDraft.set(paymentAsset());
                  assetPickerOpen.set(true);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: appTheme().colors.border,
                  backgroundColor: appTheme().colors.surface,
                }}
              >
                <TokenAvatar identity={paymentAsset().trim() || "XLM"} size={38} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {paymentAsset().split(":")[0] || "XLM"}
                  </Text>
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {paymentAsset().includes(":") ? shortAddress(paymentAsset().split(":")[1] ?? "") : t("asset.typeNative")}
                  </Text>
                </View>
                <If when={showNetworkBadge()}>
                  <StatusPill label={networkBadgeLabel()} tone={network() === "mainnet" ? "warning" : "primary"} />
                </If>
                <AppIcon name="chevronDown" size={18} color={appTheme().colors.textSecondary} />
              </Button>

              {/* Hero Amount Input Box (ref-mobile amountBox: 28px bold + Available/Max footer) */}
              <AmountHeroBox
                label={t("send.amountLabel")}
                accessibilityLabel={t("send.amountLabel")}
                value={amount()}
                placeholder="0"
                onChange={(v) => amount.set(v)}
                trailing={
                  <View
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 999,
                      backgroundColor: appTheme().colors.surfaceMuted,
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                      {paymentAsset().split(":")[0] || "XLM"}
                    </Text>
                  </View>
                }
                badge={
                  <If
                    when={(() => {
                      if (network() !== "mainnet" || discreetMode() || paymentAsset().trim().toUpperCase() !== "XLM") return null;
                      const q = freshXlmQuote();
                      const raw = amount().trim();
                      if (!q || !raw) return null;
                      const est = estimateFiat(raw, q.rate);
                      return est ? `≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()} (${q.source})` : null;
                    })()}
                  >
                    {(label) => (
                      <View
                        style={{
                          alignSelf: "flex-start",
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 8,
                          backgroundColor: appTheme().colors.surfaceMuted,
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                          {label()}
                        </Text>
                      </View>
                    )}
                  </If>
                }
                footer={
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                      {selectedAssetBalance()
                        ? discreetMode()
                          ? t("send.availableMasked")
                          : t("send.availableValue", { amount: selectedAssetBalance()! })
                        : tFmt(isChecking() ? "send.step.checkingBalance" : "send.blocked.loadErrorTitle")}
                    </Text>
                    <FresnicaButton
                      label={t("send.max")}
                      variant="ghost"
                      compact={true}
                      disabled={computeMaxAmount() === null}
                      onPress={() => { if(computeMaxAmount()!==null)void refreshAvailability(true); }}
                    />
                  </View>
                }
              />

              <If when={!isChecking() && !freshAvailability()}>
                <FresnicaButton label={tFmt("send.step.recheckBalance")} variant="secondary" compact={true}
                  onPress={() => void refreshAvailability()} />
              </If>
              <If when={requestMessage()}>
                <FresnicaCard gap={6}>
                  <SectionTitle title={t("send.request.context")} />
                  <Text>{requestMessage()}</Text>
                  <Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>{t("send.request.untrusted")}</Text>
                </FresnicaCard>
              </If>
              {/* Memo Card */}
              <FresnicaCard gap={10}>
                <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                  {t("send.memoType")}
                </Text>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  <SelectableChip label={t("send.memoNone")} selected={memoType() === "none"} onPress={() => editMemoType("none")} />
                  <SelectableChip label={t("send.memoText")} selected={memoType() === "text"} onPress={() => editMemoType("text")} />
                  <SelectableChip label={t("send.memoId")} selected={memoType() === "id"} onPress={() => editMemoType("id")} />
                  <SelectableChip label={t("send.memoHash")} selected={memoType() === "hash"} onPress={() => editMemoType("hash")} />
                  <SelectableChip label={t("send.memoReturn")} selected={memoType() === "return"} onPress={() => editMemoType("return")} />
                </View>
                <If when={memoType() !== "none"}>
                  <View style={{ gap: 4 }}>
                    <FieldInput
                      label={`Memo (${memoType().toUpperCase()})`}
                      placeholder={memoHint(memoType())}
                      value={memo()}
                      onChange={(v) => { pickedRecipientAddress = undefined; memo.set(v); }}
                    />
                    <Text style={{ fontSize: 11, color: appTheme().colors.textTertiary }}>
                      {memoHint(memoType())}
                    </Text>
                  </View>
                </If>
              </FresnicaCard>
            </View>
          </If>

          <If when={step() === "recipient" && !paymentPrep()}>
            <View style={{ gap: 14 }}>
              <ReviewAssetHero
                identity={paymentAsset().trim() || "XLM"}
                amount={amount().trim() || "0"}
                code={paymentAsset().split(":")[0] || "XLM"}
              />
              <FresnicaCard gap={12}>
                <SectionTitle title={t("send.recipientSection")} subtitle={t("send.recipientSubtitle")} />
                <FieldInput
                  label={t("send.destLabel")}
                  placeholder="G... or web+stellar:pay?..."
                  value={destination()}
                  onChange={(v) => {
                    if (v.trim().startsWith("web+stellar:") && Math.abs(v.length-destination().length)>1) {
                      try {
                        applySep7OrAddress(v);
                        reviewError.set(null);
                      } catch (err) {
                        editRecipient(v);
                        reviewError.set(err instanceof Error ? err.message : String(err));
                      }
                    } else {
                      editRecipient(v);
                      reviewError.set(v.includes("web+stellar:")&&!v.trim().startsWith("web+stellar:")?t("request.ingress.rejected.invalid"):null);
                    }
                  }}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("send.chooseRecipient")}
                      variant="secondary"
                      icon="bookUser"
                      onPress={() => recipientPickerOpen.set(true)}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("common.scanQr")}
                      variant="secondary"
                      icon="scanLine"
                      onPress={() => scannerOpen.set(true)}
                    />
                  </View>
                </View>
              </FresnicaCard>
            </View>
          </If>

          <If when={paymentPrep()}>
            {(prep) => (
              <View style={{ gap: 14 }}>
                <ReviewAssetHero
                  identity={prep().assetIdentity}
                  amount={prep().review.amount}
                  code={prep().review.asset}
                  label={paymentOperationLabel(prep().review.operation,t)}
                />
                <ReviewDetails
                  title={t("send.reviewTitle")}
                  rows={[
                    {label:t("send.review.operation"),value:paymentOperationLabel(prep().review.operation,t)},
                    { label: t("common.amount"), value: `${prep().review.amount} ${prep().review.asset}` },
                    {
                      label: t("send.review.from"), value: shortAddress(prep().review.source),
                      onInspect: () => { closeParty(); inspectedParty.set({ prepId: prep().prepId, role: "from" }); },
                    },
                    {
                      label: t("send.review.to"), value: shortAddress(prep().review.destination),
                      onInspect: () => { closeParty(); inspectedParty.set({ prepId: prep().prepId, role: "to" }); },
                    },
                    { label: t("common.networkFee"), value: `${prep().review.feeXlm} XLM` },
                    {label:t("account.network"),value:t(prep().review.network==="mainnet"?"network.mainnetFull":"network.testnetFull")},
                    { label: t("send.review.expires"), value: new Date(prep().authorization.expiresAtMs).toLocaleString() },
                    ...(prep().review.memo ? [{label:t("send.review.memo"),value:prep().review.memo!}] : []),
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
                account={tr().res.account} status={tr().res.status}
                uncertainDescription={t("send.result.uncertain.description")}
                ledger={tr().res.ledger}
                network={tr().res.network??network()}
                onDone={() => {
                  txResult.set(null);
                  homeStack.pop();
                }}
              />
            )}
          </If>
        </View>
      </Scroll>

      {/* Pinned Bottom Action Bar (1:1 with ref-mobile bottomBar) */}
      <If when={!txResult()}>
        <StickyBottomBar>
          <If when={step() === "details" && !paymentPrep()}>
            <FresnicaButton
              label={t("common.continue")}
              disabled={!canContinue()}
              onPress={() => {
                if (!canContinue()) return;
                const memoErr = validateMemoClient();
                if (memoErr) {
                  reviewError.set(memoErr);
                  return;
                }
                reviewError.set(null);
                step.set("recipient");
              }}
            />
          </If>
          <If when={step() === "recipient" && !paymentPrep()}>
            <If when={!isChecking() && !freshAvailability()}>
              <FresnicaButton label={tFmt("send.step.recheckBalance")} variant="secondary" compact={true}
                onPress={() => void refreshAvailability()} />
            </If>
            <FresnicaButton
              label={busy() ? t("send.preparing") : t("send.preparePayment")}
              icon="send"
              disabled={busy() || !canContinue()}
              onPress={() => void handlePreparePayment()}
            />
          </If>
          <If when={paymentPrep() !== null}>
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

      <BottomSheet
        open={partyDetails() !== null}
        title={t(partyDetails()?.role === "from" ? "send.review.from" : "send.review.to")}
        onClose={closeParty}
      >
        <If when={partyDetails()}>
          {(party) => (
            <View style={{ gap: 10 }}>
              <AccountIdentityCard presentation="card" address={party().address}
                name={walletDisplayName(wallets().find(w=>w.address===party().address)) || (party().contact?contacts().find(c=>contactMatchesReview(c,party().contact!))?.name:undefined) || t(party().role==="from"?"send.review.from":"send.review.to")}
                showAddress={false}/>
              <PublicAddressField address={party().address} />
              <If when={party().memo}>
                {(memo) => <Text>{t("send.review.memo")}: {memo()}</Text>}
              </If>
              <If when={contactCandidate()}>
                <If when={addContactReview() === party().prepId} else={
                  <FresnicaButton label={t("contact.add")} variant="secondary" icon="plus"
                    onPress={() => { if (contactCandidate()) { contactName.set(""); addContactReview.set(party().prepId); } }} />
                }>
                  <FieldInput label={t("settings.contactName")} placeholder="" value={contactName()} onChange={v => contactName.set(v)} />
                  <FresnicaButton label={t("settings.saveContact")} disabled={!contactName().trim()}
                    onPress={() => {
                      const exact = partyDetails(), candidate = contactCandidate();
                      if (!exact || !candidate || exact.prepId !== addContactReview()) return;
                      if (addContact(contactName(), candidate.address, candidate.memo, candidate.memoType)) {
                        addContactReview.set(null); contactName.set("");
                      }
                    }} />
                </If>
              </If>
              <FresnicaButton
                label={t("common.share")}
                icon="share2"
                variant="secondary"
                onPress={() => {
                  const current = partyDetails();
                  if (!current) return;
                  void Share.show({ title: t("common.share"), text: current.address }).catch(() => undefined);
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>

      <TransactionAuthorizationSheet {...authorization.sheet} />

      <BottomSheet
        open={assetPickerOpen()}
        title={t("send.selectAsset")}
        onClose={() => assetPickerOpen.set(false)}
      >
        <GroupedCard>
          <ListRow
            leading={<TokenAvatar identity="XLM" size={34} />}
            title="XLM"
            subtitle={t("asset.typeNative")}
            selected={paymentAsset().trim().toUpperCase() === "XLM"}
            last={(balanceSnapshot()?.assets.filter((a) => a.identity !== "XLM" && !a.identity.startsWith("LP:")).length ?? 0) === 0}
            onPress={() => {
              selectAsset("XLM");
              assetPickerOpen.set(false);
            }}
          />
          <Each
            of={(balanceSnapshot()?.assets ?? []).filter((a) => a.identity !== "XLM" && !a.identity.startsWith("LP:"))}
            key={(a) => a.identity}
          >
            {(a, idx) => (
              <ListRow
                leading={<TokenAvatar identity={a().identity} size={34} />}
                title={a().identity.split(":")[0] ?? a().identity}
                subtitle={a().identity.includes(":") ? shortAddress(a().identity.split(":")[1] ?? "") : a().identity}
                selected={paymentAsset() === a().identity}
                last={idx() === (balanceSnapshot()?.assets ?? []).filter((x) => x.identity !== "XLM" && !x.identity.startsWith("LP:")).length - 1}
                onPress={() => {
                  selectAsset(a().identity);
                  assetPickerOpen.set(false);
                }}
              />
            )}
          </Each>
        </GroupedCard>
        <FieldInput
          label={t("send.customAsset")}
          placeholder="USDC:G..."
          value={customAssetDraft()}
          onChange={(v) => customAssetDraft.set(v)}
        />
        <FresnicaButton
          label={t("common.done")}
          variant="secondary"
          disabled={!customAssetDraft().trim()}
          onPress={() => {
            selectAsset(customAssetDraft().trim());
            assetPickerOpen.set(false);
          }}
        />
      </BottomSheet>

      <If when={recipientPickerOpen()}>
        <SendAccountPicker
          title={t("send.chooseRecipient")}
          onClose={() => recipientPickerOpen.set(false)}
          contacts={contacts().map(c => ({ id: c.name, name: c.name, address: c.address, memo: c.memo, memoType: contactMemoType(c) }))}
          wallets={visibleWallets().filter(w => w.address !== selectedWallet()?.address)
            .map(w => ({ id: w.name, name: walletDisplayName(w), address: w.address }))}
          onSelect={(_tab, option) => {
            if (!recipientPickerOpen()) return;
            recipientPickerOpen.set(false);
            applyRecipient(option.address, option.memo, option.memoType);
          }}
        />
      </If>

      <If when={payerPickerOpen()}>
        <SendAccountPicker
          title={t("home.selectWallet")}
          onClose={() => payerPickerOpen.set(false)}
          wallets={visibleWallets().filter(w => w.protected)
            .map(w => ({ id: w.name, name: walletDisplayName(w), address: w.address }))}
          selected={selectedWallet()?.name}
          onSelect={(_tab, option) => {
            if (!payerPickerOpen()) return;
            payerPickerOpen.set(false);
            selectWallet(option.id);
          }}
        />
      </If>

      <QrScannerSheet
        open={scannerOpen()}
        title={t("send.scanQrTitle")}
        onClose={() => scannerOpen.set(false)}
        onDecoded={(raw) => {
          try {
            applySep7OrAddress(raw);
            reviewError.set(null);
          } catch (err) {
            reviewError.set(err instanceof Error ? err.message : String(err));
          }
        }}
      />
    </View>
  );
}
