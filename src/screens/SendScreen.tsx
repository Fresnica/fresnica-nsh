import { Picker, Text, View, signal } from "nsh";
import { Camera } from "nsh-extra";
import { ScannerView } from "nsh-scanner";
import {
  appTheme,
  assetCatalog,
  balanceSnapshot,
  canUseBiometricTxSigning,
  contacts,
  decodeQrFromPickedFile,
  discoverAnchor,
  discreetMode,
  estimateFiat,
  fetchAssetCatalog,
  fiatCurrency,
  formatFiatDisplay,
  freshXlmQuote,
  fetchPairTrades,
  inspectContractAbi,
  loadOrderBook,
  mainnetWriteEnabled,
  network,
  parseSep7Uri,
  prepareOfferOp,
  preparePaymentOp,
  prepareSwapOp,
  prepareTrustlineOp,
  quoteSwapOp,
  selectedWallet,
  sendMode,
  shortAddress,
  signSep53Message,
  signSep53WithBiometrics,
  submitCustomTxOp,
  submitCustomTxWithBiometrics,
  submitOfferOp,
  submitOfferWithBiometrics,
  submitPaymentOp,
  submitPaymentWithBiometrics,
  submitTrustlineOp,
  submitTrustlineWithBiometrics,
} from "../state/wallet";
import type {
  AnchorDiscoveryInfo,
  ContractInterfaceInfo,
  CustomTxReview,
  OfferReview,
  OrderBookSnapshot,
  PairTradesSnapshot,
  PaymentReview,
  Sep53SignatureResult,
  SubmitResult,
  SwapQuotePath,
  SwapQuoteResult,
  TrustlineReview,
} from "../types";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  Header,
  ListRow,
  SectionTitle,
  SegmentedControl,
  SelectableChip,
  BottomSheet,
  TransactionResult,
} from "../ui/components";

type OpMode = "payment" | "swap" | "trustline" | "sdex" | "explore" | "sep53";

export function SendScreen() {
  const opMode = signal<OpMode>("payment");

  // Payment fields
  const destination = signal("");
  const amount = signal("");
  const paymentAsset = signal("XLM");
  const memo = signal("");
  const paymentPrep = signal<{ prepId: string; review: PaymentReview } | null>(null);

  // Swap (Path Payment Strict Send) fields
  const swapSendAsset = signal("XLM");
  const swapSendAmount = signal("");
  const swapDestAsset = signal("");
  const swapSlippageBps = signal(100);
  const swapQuote = signal<SwapQuoteResult | null>(null);
  const swapPrep = signal<{ prepId: string; review: CustomTxReview } | null>(null);

  // Trustline fields
  const trustAsset = signal("");
  const trustAction = signal<"add" | "limit" | "remove">("add");
  const trustLimit = signal("");
  const trustPrep = signal<{ prepId: string; review: TrustlineReview } | null>(null);

  // SDEX offer fields
  const offerSide = signal<"buy" | "sell">("buy");
  const baseAsset = signal("XLM");
  const counterAsset = signal("");
  const offerAmount = signal("");
  const offerPrice = signal("1.0");
  const orderBook = signal<OrderBookSnapshot | null>(null);
  const pairTrades = signal<PairTradesSnapshot | null>(null);
  const offerPrep = signal<{ prepId: string; review: OfferReview } | null>(null);

  // Explore
  const anchorAsset = signal("");
  const anchorInfo = signal<AnchorDiscoveryInfo | null>(null);
  const contractId = signal("");
  const contractInfo = signal<ContractInterfaceInfo | null>(null);

  // SEP-53 offline signing
  const sep53Message = signal("");
  const sep53Result = signal<Sep53SignatureResult | null>(null);

  const passcode = signal("");
  const reviewError = signal<string | null>(null);
  const opOutput = signal<string | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);
  const busy = signal(false);
  const scannerOpen = signal(false);

  const isMainnetLocked = () => network() === "mainnet" && !mainnetWriteEnabled();
  const submitLabel = () =>
    network() === "mainnet" ? "Sign & Submit (Mainnet)" : "Sign & Submit (Testnet)";

  const applySep7OrAddress = (rawText: string) => {
    const parsed = parseSep7Uri(rawText);
    opMode.set("payment");
    destination.set(parsed.destination);
    if (parsed.amount) amount.set(parsed.amount);
    if (parsed.memo) memo.set(parsed.memo);
  };

  const handleCameraQr = async () => {
    reviewError.set(null);
    try {
      if (!(await Camera.available())) {
        reviewError.set("Camera is unavailable on this platform; use Pick QR Photo instead.");
        return;
      }
      const photo = await Camera.takePhoto({ maxDimension: 1280, quality: 0.9 });
      if (!photo) return;
      const decoded = await decodeQrFromPickedFile(photo.file);
      applySep7OrAddress(decoded.raw);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickQrPhoto = async () => {
    reviewError.set(null);
    try {
      const picked = await Picker.pickImages({ multiple: false, maxDimension: 1280 });
      if (!picked.length) return;
      const decoded = await decodeQrFromPickedFile(picked[0].file);
      applySep7OrAddress(decoded.raw);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePreparePayment = async () => {
    reviewError.set(null);
    opOutput.set(null);
    txResult.set(null);
    paymentPrep.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      paymentPrep.set(await preparePaymentOp(destination(), amount(), paymentAsset(), memo()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitPayment = async () => {
    const prep = paymentPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.amount} ${prep.review.asset} -> ${shortAddress(prep.review.destination)}`;
      const res = await submitPaymentOp(prep.prepId, passcode(), summary);
      passcode.set("");
      paymentPrep.set(null);
      txResult.set({ title: "Transaction submitted", summary, res });
    } catch (err) {
      passcode.set("");
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleQuoteSwap = async () => {
    reviewError.set(null);
    swapQuote.set(null);
    swapPrep.set(null);
    busy.set(true);
    try {
      swapQuote.set(await quoteSwapOp(swapSendAsset(), swapSendAmount(), swapDestAsset(), swapSlippageBps()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareSwap = async (q: SwapQuotePath) => {
    reviewError.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      swapPrep.set(
        await prepareSwapOp(swapSendAsset(), swapSendAmount(), swapDestAsset(), q.destMin, q.path),
      );
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitSwap = async () => {
    const prep = swapPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const res = await submitCustomTxOp(prep.prepId, passcode(), "swap", prep.review.summary);
      passcode.set("");
      swapPrep.set(null);
      txResult.set({ title: "Swap submitted", summary: prep.review.summary, res });
    } catch (err) {
      passcode.set("");
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareTrustline = async () => {
    reviewError.set(null);
    txResult.set(null);
    trustPrep.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      trustPrep.set(await prepareTrustlineOp(trustAsset(), trustAction(), trustLimit()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitTrustline = async () => {
    const prep = trustPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.asset}`;
      const res = await submitTrustlineOp(prep.prepId, passcode(), summary);
      passcode.set("");
      trustPrep.set(null);
      txResult.set({ title: "Trustline submitted", summary, res });
    } catch (err) {
      passcode.set("");
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleLoadOrderBook = async () => {
    reviewError.set(null);
    busy.set(true);
    try {
      orderBook.set(await loadOrderBook(baseAsset(), counterAsset()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleLoadPairTrades = async () => {
    reviewError.set(null);
    busy.set(true);
    try {
      pairTrades.set(await fetchPairTrades(baseAsset(), counterAsset()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareOffer = async () => {
    reviewError.set(null);
    txResult.set(null);
    offerPrep.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      offerPrep.set(await prepareOfferOp(offerSide(), baseAsset(), counterAsset(), offerAmount(), offerPrice()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitOffer = async () => {
    const prep = offerPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const res = await submitOfferOp(prep.prepId, passcode(), prep.review.summary);
      passcode.set("");
      offerPrep.set(null);
      txResult.set({ title: "Offer submitted", summary: prep.review.summary, res });
    } catch (err) {
      passcode.set("");
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleLoadCatalog = async () => {
    reviewError.set(null);
    busy.set(true);
    try {
      await fetchAssetCatalog(true);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleDiscoverAnchor = async () => {
    reviewError.set(null);
    busy.set(true);
    try {
      anchorInfo.set(await discoverAnchor(anchorAsset()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleInspectContract = async () => {
    reviewError.set(null);
    busy.set(true);
    try {
      contractInfo.set(await inspectContractAbi(contractId()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitPaymentBio = async () => {
    const prep = paymentPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.amount} ${prep.review.asset} -> ${shortAddress(prep.review.destination)}`;
      const res = await submitPaymentWithBiometrics(prep.prepId, summary);
      paymentPrep.set(null);
      txResult.set({ title: "Transaction submitted", summary, res });
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitSwapBio = async () => {
    const prep = swapPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const res = await submitCustomTxWithBiometrics(prep.prepId, "swap", prep.review.summary);
      swapPrep.set(null);
      txResult.set({ title: "Swap submitted", summary: prep.review.summary, res });
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitTrustlineBio = async () => {
    const prep = trustPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.asset}`;
      const res = await submitTrustlineWithBiometrics(prep.prepId, summary);
      trustPrep.set(null);
      txResult.set({ title: "Trustline submitted", summary, res });
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitOfferBio = async () => {
    const prep = offerPrep();
    if (!prep) return;
    reviewError.set(null);
    busy.set(true);
    try {
      const res = await submitOfferWithBiometrics(prep.prepId, prep.review.summary);
      offerPrep.set(null);
      txResult.set({ title: "Offer submitted", summary: prep.review.summary, res });
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSignSep53Bio = async () => {
    reviewError.set(null);
    opOutput.set(null);
    try {
      const sig = await signSep53WithBiometrics(sep53Message());
      sep53Result.set(sig);
      opOutput.set(`SEP-53 signature: ${sig.signature}`);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSignSep53 = () => {
    reviewError.set(null);
    opOutput.set(null);
    try {
      const sig = signSep53Message(sep53Message(), passcode());
      sep53Result.set(sig);
      passcode.set("");
      opOutput.set(`SEP-53 signature: ${sig.signature}`);
    } catch (err) {
      passcode.set("");
      reviewError.set(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <Header
        eyebrow="Stellar Operations"
        title="Send, Trade & Sign"
        subtitle={
          selectedWallet()
            ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
            : "No wallet selected"
        }
        leading={
          <FresnicaButton label="Back" variant="ghost" compact={true} onPress={() => sendMode.set(false)} />
        }
      />

      <If when={isMainnetLocked()}>
        <FresnicaCard gap={6}>
          <Text style={{ color: appTheme().colors.warning, fontSize: 13, fontWeight: "700" }}>
            Mainnet submission is locked in preview builds
          </Text>
          <Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>
            Enable Mainnet Signing in Settings or switch to Testnet to prepare and submit transactions.
          </Text>
        </FresnicaCard>
      </If>

      <If when={txResult()}>
        {(tr) => (
          <TransactionResult
            title={tr().title}
            summary={tr().summary}
            hash={tr().res.hash}
            ledger={tr().res.ledger}
            network={network()}
            onDone={() => txResult.set(null)}
          />
        )}
      </If>

      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        <SelectableChip label="Payment" selected={opMode() === "payment"} onPress={() => opMode.set("payment")} />
        <SelectableChip label="Swap" selected={opMode() === "swap"} onPress={() => opMode.set("swap")} />
        <SelectableChip label="Trust" selected={opMode() === "trustline"} onPress={() => opMode.set("trustline")} />
        <SelectableChip label="SDEX" selected={opMode() === "sdex"} onPress={() => opMode.set("sdex")} />
        <SelectableChip label="Explore" selected={opMode() === "explore"} onPress={() => opMode.set("explore")} />
        <SelectableChip label="SEP-53" selected={opMode() === "sep53"} onPress={() => opMode.set("sep53")} />
      </View>

      <FresnicaCard gap={10}>
        <If when={opMode() === "payment"}>
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <FresnicaButton label="Live QR Scanner" variant="secondary" compact={true} onPress={() => scannerOpen.set(true)} />
              <FresnicaButton label="Camera Photo QR" variant="secondary" compact={true} onPress={() => void handleCameraQr()} />
              <FresnicaButton label="Pick QR Photo" variant="secondary" compact={true} onPress={() => void handlePickQrPhoto()} />
            </View>

            <If when={(balanceSnapshot()?.assets.length ?? 0) > 0}>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <Each of={balanceSnapshot()!.assets.filter((a) => !a.identity.startsWith("LP:"))} key={(a) => a.identity}>
                  {(a) => (
                    <SelectableChip
                      label={a().identity.split(":")[0] ?? a().identity}
                      selected={paymentAsset() === a().identity}
                      onPress={() => paymentAsset.set(a().identity)}
                    />
                  )}
                </Each>
              </View>
            </If>

            <If when={contacts().length > 0}>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <Each of={contacts()} key={(c) => c.name}>
                  {(c) => (
                    <SelectableChip
                      label={c().name}
                      selected={destination() === c().address}
                      onPress={() => {
                        destination.set(c().address);
                        if (c().memo) memo.set(c().memo!);
                      }}
                    />
                  )}
                </Each>
              </View>
            </If>

            <FieldInput label="Asset (XLM or CODE:ISSUER)" placeholder="XLM" value={paymentAsset()} onChange={(v) => paymentAsset.set(v)} />
            <FieldInput
              label="Destination address"
              placeholder="G... or web+stellar:pay?..."
              value={destination()}
              onChange={(v) => {
                if (v.trim().startsWith("web+stellar:")) {
                  try {
                    applySep7OrAddress(v);
                    reviewError.set(null);
                  } catch (err) {
                    destination.set(v);
                    reviewError.set(err instanceof Error ? err.message : String(err));
                  }
                } else {
                  destination.set(v);
                }
              }}
            />
            <FieldInput label="Amount" placeholder="10" value={amount()} onChange={(v) => amount.set(v)} />
            <If when={(() => {
              if (discreetMode() || paymentAsset().trim().toUpperCase() !== "XLM") return null;
              const q = freshXlmQuote();
              const raw = amount().trim();
              if (!q || !raw) return null;
              const est = estimateFiat(raw, q.rate);
              return est ? `≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()} (${q.source})` : null;
            })()}>
              {(label) => (
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                  {label()}
                </Text>
              )}
            </If>
            <FieldInput label="Memo (optional)" placeholder="Payment reference" value={memo()} onChange={(v) => memo.set(v)} />
            <FresnicaButton label={busy() ? "Preparing..." : "Prepare Payment"} disabled={busy()} onPress={() => void handlePreparePayment()} />

            <If when={paymentPrep()}>
              {(prep) => (
                <View style={{ borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle, paddingTop: 10, gap: 8 }}>
                  <SectionTitle
                    title="fresnica-client Payment Review"
                    subtitle={`${prep().review.operation} · fee ${prep().review.feeXlm} XLM · ${prep().review.network}`}
                  />
                  <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>
                    {`${prep().review.amount} ${prep().review.asset} -> ${prep().review.destination}`}
                  </Text>
                  <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
                  <FresnicaButton label={submitLabel()} disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitPayment()} />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton label="Sign with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitPaymentBio()} />
                  </If>
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "swap"}>
          <View style={{ gap: 10 }}>
            <SectionTitle eyebrow="Path Payment Strict Send" title="Swap Assets" subtitle="Horizon path quotes with integer slippage bounds" />
            <FieldInput label="Send asset" placeholder="XLM" value={swapSendAsset()} onChange={(v) => swapSendAsset.set(v)} />
            <FieldInput label="Send amount" placeholder="10" value={swapSendAmount()} onChange={(v) => swapSendAmount.set(v)} />
            <FieldInput label="Receive asset (CODE:ISSUER)" placeholder="USDC:G..." value={swapDestAsset()} onChange={(v) => swapDestAsset.set(v)} />
            <View style={{ flexDirection: "row", gap: 6 }}>
              <SelectableChip label="0.5%" selected={swapSlippageBps() === 50} onPress={() => swapSlippageBps.set(50)} />
              <SelectableChip label="1%" selected={swapSlippageBps() === 100} onPress={() => swapSlippageBps.set(100)} />
              <SelectableChip label="3%" selected={swapSlippageBps() === 300} onPress={() => swapSlippageBps.set(300)} />
            </View>
            <FresnicaButton label={busy() ? "Quoting..." : "Get Swap Quote"} disabled={busy()} onPress={() => void handleQuoteSwap()} />

            <If when={swapQuote()}>
              {(sq) => (
                <View style={{ gap: 6 }}>
                  <If
                    when={sq().quotes.length > 0}
                    else={<Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>No swap paths found for this pair.</Text>}
                  >
                    <Each of={sq().quotes} key={(q) => `${q.destinationAmount}:${q.path.join(",")}`}>
                      {(q) => (
                        <ListRow
                          title={`Est. ${q().destinationAmount} ${sq().destAsset.split(":")[0]}`}
                          subtitle={`Min ${q().destMin} · Hops: ${q().path.length === 0 ? "direct" : q().path.map((h) => h.split(":")[0]).join(" -> ")}`}
                          actionButton={
                            <FresnicaButton label="Select" compact={true} onPress={() => void handlePrepareSwap(q())} />
                          }
                        />
                      )}
                    </Each>
                  </If>
                </View>
              )}
            </If>

            <If when={swapPrep()}>
              {(prep) => (
                <View style={{ borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle, paddingTop: 10, gap: 8 }}>
                  <SectionTitle title="Swap Review" subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`} />
                  <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
                  <FresnicaButton label="Sign & Submit Swap" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitSwap()} />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton label="Sign Swap with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitSwapBio()} />
                  </If>
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "trustline"}>
          <View style={{ gap: 10 }}>
            <FresnicaButton label="Load Verified Asset Catalog" variant="secondary" compact={true} onPress={() => void handleLoadCatalog()} />
            <If when={assetCatalog().length > 0}>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <Each of={assetCatalog().slice(0, 8)} key={(a) => a.identity}>
                  {(entry) => (
                    <SelectableChip
                      label={entry().identity.split(":")[0] ?? entry().identity}
                      selected={trustAsset() === entry().identity}
                      onPress={() => trustAsset.set(entry().identity)}
                    />
                  )}
                </Each>
              </View>
            </If>
            <FieldInput label="Asset (CODE:ISSUER)" placeholder="USDC:G..." value={trustAsset()} onChange={(v) => trustAsset.set(v)} />
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              <SelectableChip label="Add" selected={trustAction() === "add"} onPress={() => trustAction.set("add")} />
              <SelectableChip label="Set Limit" selected={trustAction() === "limit"} onPress={() => trustAction.set("limit")} />
              <SelectableChip label="Remove" selected={trustAction() === "remove"} onPress={() => trustAction.set("remove")} />
            </View>
            <FieldInput label="Limit (optional)" placeholder="1000" value={trustLimit()} onChange={(v) => trustLimit.set(v)} />
            <FresnicaButton label={busy() ? "Preparing..." : "Prepare Trustline"} disabled={busy()} onPress={() => void handlePrepareTrustline()} />
            <If when={trustPrep()}>
              {(prep) => (
                <View style={{ borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle, paddingTop: 10, gap: 8 }}>
                  <SectionTitle title="fresnica-client Trustline Review" subtitle={`${prep().review.operation} · ${prep().review.asset} · fee ${prep().review.feeXlm} XLM`} />
                  <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
                  <FresnicaButton label="Sign & Submit Trustline" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitTrustline()} />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton label="Sign Trustline with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitTrustlineBio()} />
                  </If>
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "sdex"}>
          <View style={{ gap: 10 }}>
            <SegmentedControl
              options={[{ id: "buy", label: "Buy" }, { id: "sell", label: "Sell" }]}
              selected={offerSide()}
              onSelect={(id) => offerSide.set(id)}
            />
            <FieldInput label="Base asset" placeholder="XLM" value={baseAsset()} onChange={(v) => baseAsset.set(v)} />
            <FieldInput label="Counter asset (CODE:ISSUER)" placeholder="USDC:G..." value={counterAsset()} onChange={(v) => counterAsset.set(v)} />
            <FieldInput label="Offer amount" placeholder="10" value={offerAmount()} onChange={(v) => offerAmount.set(v)} />
            <FieldInput label="Offer price" placeholder="1.0" value={offerPrice()} onChange={(v) => offerPrice.set(v)} />
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <FresnicaButton label="Load Order Book" variant="secondary" compact={true} onPress={() => void handleLoadOrderBook()} />
              <FresnicaButton label="Pair Trades" variant="secondary" compact={true} onPress={() => void handleLoadPairTrades()} />
              <FresnicaButton label={busy() ? "Preparing..." : "Prepare Offer"} compact={true} disabled={busy()} onPress={() => void handlePrepareOffer()} />
            </View>
            <If when={orderBook()}>
              {(ob) => (
                <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                  {`Order Book ${ob().base}/${ob().counter}: ${ob().bids.length} bids · ${ob().asks.length} asks`}
                </Text>
              )}
            </If>
            <If when={pairTrades()}>
              {(pt) => (
                <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                  {`Recent pair trades (${pt().base}/${pt().counter}): ${pt().trades.length}`}
                </Text>
              )}
            </If>
            <If when={offerPrep()}>
              {(prep) => (
                <View style={{ borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle, paddingTop: 10, gap: 8 }}>
                  <SectionTitle title="fresnica-client SDEX Offer Review" subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`} />
                  <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
                  <FresnicaButton label="Sign & Submit Offer" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitOffer()} />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton label="Sign Offer with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitOfferBio()} />
                  </If>
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "explore"}>
          <View style={{ gap: 14 }}>
            <View style={{ gap: 8 }}>
              <SectionTitle eyebrow="SEP-6 / SEP-10 / SEP-24" title="Anchor Discovery" subtitle="Resolve issuer home_domain & stellar.toml endpoints" />
              <FieldInput label="Issued Asset (CODE:ISSUER)" placeholder="USDC:G..." value={anchorAsset()} onChange={(v) => anchorAsset.set(v)} />
              <FresnicaButton label="Discover Anchor" variant="secondary" disabled={busy()} onPress={() => void handleDiscoverAnchor()} />
              <If when={anchorInfo()}>
                {(disc) => (
                  <ListRow
                    title={disc().home_domain}
                    subtitle={`SEP-24: ${disc().capabilities.sep24_url ?? "none"} · SEP-6: ${disc().capabilities.sep6_url ?? "none"}`}
                  />
                )}
              </If>
            </View>
            <View style={{ gap: 8, paddingTop: 10, borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle }}>
              <SectionTitle eyebrow="Soroban RPC" title="Contract ABI Inspector" subtitle="Inspect contract functions via stellar-rpc-client" />
              <FieldInput label="Contract ID (C...)" placeholder="C..." value={contractId()} onChange={(v) => contractId.set(v)} />
              <FresnicaButton label={busy() ? "Inspecting..." : "Inspect Contract ABI"} disabled={busy()} onPress={() => void handleInspectContract()} />
              <If when={contractInfo()}>
                {(info) => (
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                      {`Contract ${shortAddress(info().contractId)} (${info().functions.length} functions)`}
                    </Text>
                    <Each of={info().functions} key={(f) => f.name}>
                      {(fnItem) => (
                        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                          {`${fnItem().name}(${fnItem().outputs.join(", ")})`}
                        </Text>
                      )}
                    </Each>
                  </View>
                )}
              </If>
            </View>
          </View>
        </If>

        <If when={opMode() === "sep53"}>
          <View style={{ gap: 10 }}>
            <FieldInput label="Message to sign" placeholder="Hello Stellar" value={sep53Message()} onChange={(v) => sep53Message.set(v)} />
            <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
            <FresnicaButton label="Sign SEP-53 Message" onPress={handleSignSep53} />
            <If when={canUseBiometricTxSigning()}>
              <FresnicaButton label="Sign SEP-53 with Biometrics" variant="secondary" onPress={() => void handleSignSep53Bio()} />
            </If>
            <If when={sep53Result()}>
              {(sig) => (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.positive }}>
                    {`Signed by ${shortAddress(sig().signerPublicKey)}`}
                  </Text>
                  <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>{sig().signature}</Text>
                </View>
              )}
            </If>
          </View>
        </If>
      </FresnicaCard>

      <If when={reviewError()}>
        {(err) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.negative, fontSize: 12 }}>{err()}</Text>
          </FresnicaCard>
        )}
      </If>

      <If when={opOutput()}>
        {(msg) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.positive, fontSize: 12 }}>{msg()}</Text>
          </FresnicaCard>
        )}
      </If>

      <BottomSheet
        open={scannerOpen()}
        title="Live QR Scanner"
        onClose={() => scannerOpen.set(false)}
      >
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
            Point camera at a Stellar G... address or web+stellar:pay? QR code.
          </Text>
          <ScannerView
            active={scannerOpen()}
            formats={["qr_code"]}
            style={{ width: "100%", height: 260, borderRadius: 10 }}
            onScan={(e) => {
              const first = e.codes[0];
              if (!first) return;
              try {
                applySep7OrAddress(first.rawValue);
                scannerOpen.set(false);
                reviewError.set(null);
              } catch (err) {
                scannerOpen.set(false);
                reviewError.set(err instanceof Error ? err.message : String(err));
              }
            }}
            onError={(e) => {
              reviewError.set(`Scanner unavailable (${e.code}): ${e.message}`);
            }}
          />
        </View>
      </BottomSheet>
    </View>
  );
}
