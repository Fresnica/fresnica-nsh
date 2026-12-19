import { Scroll, Text, View, signal } from "nsh";
import { homeStack } from "../state/navigation";
import {
  appTheme,
  canUseBiometricTxSigning,
  mainnetWriteEnabled,
  network,
  prepareSwapOp,
  quoteSwapOp,
  submitCustomTxOp,
  submitCustomTxWithBiometrics,
} from "../state/wallet";
import type { CustomTxReview, SubmitResult, SwapQuoteResult } from "../types";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  SectionTitle,
  SelectableChip,
  SubpageHeader,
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

  const isMainnetLocked = () => network() === "mainnet" && !mainnetWriteEnabled();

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
    if (isMainnetLocked()) {
      errMsg.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      const best = q.quotes[0];
      if (!best) throw new Error("No swap path found for this pair");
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
      txResult.set({ title: "Swap submitted", summary: prep.review.summary, res });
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
      txResult.set({ title: "Swap submitted", summary: prep.review.summary, res });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title="Swap"
        subtitle="Path Payment Strict Send"
        onBack={() => homeStack.pop()}
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>

      <If when={txResult()}>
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

      <If when={errMsg()}>
        {(err) => (
          <FresnicaCard>
            <Text style={{ color: appTheme().colors.negative, fontSize: 12 }}>{err()}</Text>
          </FresnicaCard>
        )}
      </If>

      <FresnicaCard gap={10}>
        <FieldInput label="Send asset" placeholder="XLM" value={sendAsset()} onChange={(v) => sendAsset.set(v)} />
        <FieldInput label="Send amount" placeholder="10" value={sendAmount()} onChange={(v) => sendAmount.set(v)} />
        <FieldInput label="Receive asset (CODE:ISSUER)" placeholder="USDC:G..." value={destAsset()} onChange={(v) => destAsset.set(v)} />
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          <SelectableChip label="0.5%" selected={slippageBps() === 50} onPress={() => slippageBps.set(50)} />
          <SelectableChip label="1%" selected={slippageBps() === 100} onPress={() => slippageBps.set(100)} />
          <SelectableChip label="2%" selected={slippageBps() === 200} onPress={() => slippageBps.set(200)} />
        </View>
        <FresnicaButton
          label={busy() ? "Quoting..." : "Get Swap Quote"}
          variant="secondary"
          disabled={busy()}
          onPress={() => void handleQuote()}
        />
      </FresnicaCard>

      <If when={quote()}>
        {(q) => (
          <FresnicaCard gap={8}>
            <SectionTitle title="Horizon Path Quote" subtitle={`Estimated: ${q().quotes[0]?.destinationAmount ?? "N/A"}`} />
            <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
              {q().quotes[0]
                ? `Minimum received (${slippageBps() / 100}% slippage): ${q().quotes[0]!.destMin} · Hops: ${q().quotes[0]!.path.length}`
                : "No swap path available"}
            </Text>
            <FresnicaButton label="Prepare Swap" disabled={busy()} onPress={() => void handlePrepare()} />
          </FresnicaCard>
        )}
      </If>

      <If when={swapPrep()}>
        {(prep) => (
          <FresnicaCard gap={10}>
            <SectionTitle title="Swap Review" subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`} />
            <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
            <FresnicaButton label="Sign & Submit Swap" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmit()} />
            <If when={canUseBiometricTxSigning()}>
              <FresnicaButton label="Sign Swap with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitBio()} />
            </If>
          </FresnicaCard>
        )}
      </If>
        </View>
      </Scroll>
    </View>
  );
}
