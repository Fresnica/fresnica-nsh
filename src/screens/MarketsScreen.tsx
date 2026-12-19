import { Scroll, Text, View, signal } from "nsh";
import { homeStack } from "../state/navigation";
import {
  appTheme,
  canUseBiometricTxSigning,
  fetchPairTrades,
  inspectContractAbi,
  loadOrderBook,
  mainnetWriteEnabled,
  network,
  prepareOfferOp,
  signSep53Message,
  signSep53WithBiometrics,
  submitOfferOp,
  submitOfferWithBiometrics,
} from "../state/wallet";
import type {
  ContractInterfaceInfo,
  OfferReview,
  OrderBookSnapshot,
  PairTradesSnapshot,
  Sep53SignatureResult,
  SubmitResult,
} from "../types";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  SectionTitle,
  SegmentedControl,
  SelectableChip,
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
  const offerPrep = signal<{ prepId: string; review: OfferReview } | null>(null);

  const contractId = signal("");
  const contractInfo = signal<ContractInterfaceInfo | null>(null);

  const sep53Message = signal("");
  const sep53Result = signal<Sep53SignatureResult | null>(null);

  const passcode = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const outputMsg = signal<string | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);

  const isMainnetLocked = () => network() === "mainnet" && !mainnetWriteEnabled();

  const handleLoadOrderBook = async () => {
    errMsg.set(null);
    busy.set(true);
    try {
      orderBook.set(await loadOrderBook(baseAsset(), counterAsset()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleLoadTrades = async () => {
    errMsg.set(null);
    busy.set(true);
    try {
      pairTrades.set(await fetchPairTrades(baseAsset(), counterAsset()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareOffer = async () => {
    errMsg.set(null);
    txResult.set(null);
    offerPrep.set(null);
    if (isMainnetLocked()) {
      errMsg.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      offerPrep.set(await prepareOfferOp(offerSide(), baseAsset(), counterAsset(), offerAmount(), offerPrice()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitOffer = async () => {
    const prep = offerPrep();
    if (!prep) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const res = await submitOfferOp(prep.prepId, passcode(), prep.review.summary);
      passcode.set("");
      offerPrep.set(null);
      txResult.set({ title: "Offer submitted", summary: prep.review.summary, res });
    } catch (err) {
      passcode.set("");
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitOfferBio = async () => {
    const prep = offerPrep();
    if (!prep) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const res = await submitOfferWithBiometrics(prep.prepId, prep.review.summary);
      offerPrep.set(null);
      txResult.set({ title: "Offer submitted", summary: prep.review.summary, res });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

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
      <SubpageHeader title="Markets & Tools" subtitle="SDEX · Soroban · SEP-53" onBack={() => homeStack.pop()} />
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
            ledger={tr().res.ledger}
            network={network()}
            onDone={() => txResult.set(null)}
          />
        )}
      </If>

      <If when={errMsg()}>
        {(err) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.negative, fontSize: 12 }}>{err()}</Text>
          </FresnicaCard>
        )}
      </If>

      <If when={toolTab() === "sdex"}>
        <FresnicaCard gap={10}>
          <FieldInput label="Base asset" placeholder="XLM" value={baseAsset()} onChange={(v) => baseAsset.set(v)} />
          <FieldInput label="Counter asset (CODE:ISSUER)" placeholder="USDC:G..." value={counterAsset()} onChange={(v) => counterAsset.set(v)} />
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            <SelectableChip label="Buy" selected={offerSide() === "buy"} onPress={() => offerSide.set("buy")} />
            <SelectableChip label="Sell" selected={offerSide() === "sell"} onPress={() => offerSide.set("sell")} />
            <FresnicaButton label="Order book" variant="secondary" compact={true} onPress={() => void handleLoadOrderBook()} />
            <FresnicaButton label="Recent trades" variant="secondary" compact={true} onPress={() => void handleLoadTrades()} />
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <FieldInput label="Offer amount" placeholder="5" value={offerAmount()} onChange={(v) => offerAmount.set(v)} />
            </View>
            <View style={{ flex: 1 }}>
              <FieldInput label="Offer price" placeholder="0.2" value={offerPrice()} onChange={(v) => offerPrice.set(v)} />
            </View>
          </View>
          <FresnicaButton label="Prepare Offer" disabled={busy()} onPress={() => void handlePrepareOffer()} />

          <If when={orderBook()}>
            {(ob) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {`Order book: ${ob().bids.length} bids / ${ob().asks.length} asks`}
              </Text>
            )}
          </If>
          <If when={pairTrades()}>
            {(pt) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {`Recent trades: ${pt().trades.length} records`}
              </Text>
            )}
          </If>
          <If when={offerPrep()}>
            {(prep) => (
              <View style={{ borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle, paddingTop: 10, gap: 8 }}>
                <SectionTitle title="Offer Review" subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`} />
                <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
                <FresnicaButton label="Sign & Submit Offer" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitOffer()} />
                <If when={canUseBiometricTxSigning()}>
                  <FresnicaButton label="Sign Offer with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitOfferBio()} />
                </If>
              </View>
            )}
          </If>
        </FresnicaCard>
      </If>

      <If when={toolTab() === "soroban"}>
        <FresnicaCard gap={10}>
          <SectionTitle title="Soroban Contract ABI" subtitle="Inspect exported functions via RPC" />
          <FieldInput label="Contract ID (C...)" placeholder="C..." value={contractId()} onChange={(v) => contractId.set(v)} />
          <FresnicaButton label="Inspect contract ABI" variant="secondary" disabled={busy()} onPress={() => void handleInspectContract()} />
          <If when={contractInfo()}>
            {(info) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                {`Functions (${info().functions.length}): ${info().functions.map((f) => f.name).join(", ")}`}
              </Text>
            )}
          </If>
        </FresnicaCard>
      </If>

      <If when={toolTab() === "sep53"}>
        <FresnicaCard gap={10}>
          <SectionTitle title="SEP-53 Message Signing" subtitle="Off-chain Ed25519 signature" />
          <FieldInput label="Message to sign" placeholder="Challenge text" value={sep53Message()} onChange={(v) => sep53Message.set(v)} />
          <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
          <FresnicaButton label="Sign SEP-53 Message" onPress={handleSignSep53} />
          <If when={canUseBiometricTxSigning()}>
            <FresnicaButton label="Sign SEP-53 with Biometrics" variant="secondary" onPress={() => void handleSignSep53Bio()} />
          </If>
          <If when={outputMsg()}>
            {(out) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.incoming }}>{out()}</Text>
            )}
          </If>
          <If when={sep53Result()}>
            {(r) => (
              <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                {`Signer: ${r().signerPublicKey}`}
              </Text>
            )}
          </If>
        </FresnicaCard>
      </If>
        </View>
      </Scroll>
    </View>
  );
}
