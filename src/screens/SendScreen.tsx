import { Scroll, Text, View, effect, signal } from "nsh";
import { homeStack, sendPrefillUri } from "../state/navigation";
import {
  appTheme,
  balanceSnapshot,
  canUseBiometricTxSigning,
  contacts,
  discreetMode,
  estimateFiat,
  fiatCurrency,
  formatFiatDisplay,
  freshXlmQuote,
  mainnetWriteEnabled,
  network,
  parseSep7Uri,
  preparePaymentOp,
  selectedWallet,
  shortAddress,
  submitPaymentOp,
  submitPaymentWithBiometrics,
} from "../state/wallet";
import type { PaymentReview, SubmitResult } from "../types";
import { QrScannerSheet } from "../ui/QrScannerSheet";
import {
  AccountAvatar,
  AppIcon,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ReviewDetails,
  SectionTitle,
  SelectableChip,
  StatusPill,
  SubpageHeader,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";

export function SendScreen() {
  const paymentAsset = signal("XLM");
  const destination = signal("");
  const amount = signal("");
  const memo = signal("");
  const passcode = signal("");
  const scannerOpen = signal(false);
  const busy = signal(false);
  const reviewError = signal<string | null>(null);
  const paymentPrep = signal<{ prepId: string; review: PaymentReview } | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);

  const isMainnetLocked = () => network() === "mainnet" && !mainnetWriteEnabled();

  const selectedAssetBalance = () => {
    const id = paymentAsset().trim();
    const snap = balanceSnapshot();
    if (!snap) return null;
    if (id.toUpperCase() === "XLM") return snap.xlmBalance;
    const hit = snap.assets.find((a) => a.identity === id);
    return hit?.balance ?? null;
  };

  const applySep7OrAddress = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("web+stellar:")) {
      const parsed = parseSep7Uri(trimmed);
      destination.set(parsed.destination);
      if (parsed.amount) amount.set(parsed.amount);
      if (parsed.memo) memo.set(parsed.memo);
      paymentAsset.set("XLM");
      return;
    }
    destination.set(trimmed);
  };

  effect(() => {
    const pre = sendPrefillUri();
    if (!pre) return;
    sendPrefillUri.set(null);
    try {
      applySep7OrAddress(pre);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    }
  });

  const handlePreparePayment = async () => {
    reviewError.set(null);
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

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title="Send"
        subtitle={
          selectedWallet()
            ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
            : undefined
        }
        onBack={() => homeStack.pop()}
        trailing={
          <FresnicaButton
            label="Scan QR"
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
            {(w) => (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderRadius: 14,
                  backgroundColor: appTheme().colors.surface,
                  borderWidth: 1,
                  borderColor: appTheme().colors.separatorSubtle,
                  gap: 10,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                  <AccountAvatar address={w().address} size={34} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                      {w().name}
                    </Text>
                    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                      {shortAddress(w().address)}
                    </Text>
                  </View>
                </View>
                <StatusPill
                  label={network().toUpperCase()}
                  tone={network() === "mainnet" ? "warning" : "primary"}
                />
              </View>
            )}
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

          <FresnicaCard gap={12}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <TokenAvatar identity={paymentAsset().trim() || "XLM"} size={34} />
                <View>
                  <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {paymentAsset().split(":")[0] || "XLM"}
                  </Text>
                  <If when={selectedAssetBalance()}>
                    {(bal) => (
                      <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                        {discreetMode() ? "Available: ••••" : `Available: ${bal()}`}
                      </Text>
                    )}
                  </If>
                </View>
              </View>
              <If when={isMainnetLocked()}>
                <StatusPill label="Preview lock" tone="warning" />
              </If>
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

            <FieldInput
              label="Asset (XLM or CODE:ISSUER)"
              placeholder="XLM"
              value={paymentAsset()}
              onChange={(v) => paymentAsset.set(v)}
            />
          </FresnicaCard>

          <FresnicaCard gap={12}>
            <SectionTitle title="Recipient & Amount" subtitle="Paste a G... address, SEP-0007 URI, or pick a contact" />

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

            <If
              when={(() => {
                if (discreetMode() || paymentAsset().trim().toUpperCase() !== "XLM") return null;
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

            <FieldInput label="Memo (optional)" placeholder="Payment reference" value={memo()} onChange={(v) => memo.set(v)} />

            <FresnicaButton
              label={busy() ? "Preparing..." : "Prepare Payment"}
              icon="send"
              disabled={busy()}
              onPress={() => void handlePreparePayment()}
            />
          </FresnicaCard>

          <If when={paymentPrep()}>
            {(prep) => (
              <View style={{ gap: 12 }}>
                <ReviewDetails
                  title="Payment Review"
                  rows={[
                    { label: "Operation", value: prep().review.operation },
                    { label: "Amount", value: `${prep().review.amount} ${prep().review.asset}` },
                    { label: "Destination", value: shortAddress(prep().review.destination) },
                    { label: "Network fee", value: `${prep().review.feeXlm} XLM` },
                    { label: "Network", value: prep().review.network },
                  ]}
                />
                <FresnicaCard gap={10}>
                  <FieldInput
                    label="Signing passcode"
                    placeholder="Enter wallet passcode"
                    value={passcode()}
                    masked={true}
                    onChange={(v) => passcode.set(v)}
                  />
                  <FresnicaButton
                    label={network() === "mainnet" ? "Sign & Submit (Mainnet)" : "Sign & Submit (Testnet)"}
                    icon="shieldCheck"
                    disabled={busy() || isMainnetLocked()}
                    onPress={() => void handleSubmitPayment()}
                  />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton
                      label="Sign with Biometrics"
                      icon="fingerprint"
                      variant="secondary"
                      disabled={busy() || isMainnetLocked()}
                      onPress={() => void handleSubmitPaymentBio()}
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

          <QrScannerSheet
            open={scannerOpen()}
            title="Scan Payment QR"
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
      </Scroll>
    </View>
  );
}
