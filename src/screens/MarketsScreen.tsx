import { Clipboard, Scroll, Text, View, signal } from "nsh";
import { offerDisplayPrice } from "../core/ref/offerDisplayPrice";
import { rationalPrice } from "../core/ref/offerPolicy";
import { homeStack } from "../state/navigation";
import {
  appTheme,
  canUseBiometricTxSigning,
  fetchPairTrades,
  inspectContractAbi,
  loadOrderBook,
  network,
  prepareOfferOp,
  signSep53Message,
  signSep53WithBiometrics,
  statusBanner,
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

  const isMainnetLocked = () => false;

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
      <SubpageHeader
        title="Markets & Tools"
        subtitle="SDEX · Soroban · SEP-53"
        onBack={() => homeStack.pop()}
        trailing={
          <StatusPill
            label={network().toUpperCase()}
            tone={network() === "mainnet" ? "warning" : "primary"}
          />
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
                    title="Stellar DEX Pair"
                    subtitle="Inspect live order book depth or place a limit offer"
                  />
                </View>
                <FieldInput label="Base asset" placeholder="XLM" value={baseAsset()} onChange={(v) => baseAsset.set(v)} />
                <FieldInput
                  label="Counter asset (CODE:ISSUER)"
                  placeholder="USDC:G..."
                  value={counterAsset()}
                  onChange={(v) => counterAsset.set(v)}
                />
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <SelectableChip label="Buy" selected={offerSide() === "buy"} onPress={() => offerSide.set("buy")} />
                  <SelectableChip label="Sell" selected={offerSide() === "sell"} onPress={() => offerSide.set("sell")} />
                  <FresnicaButton
                    label="Order book"
                    variant="secondary"
                    compact={true}
                    onPress={() => void handleLoadOrderBook()}
                  />
                  <FresnicaButton
                    label="Recent trades"
                    variant="secondary"
                    compact={true}
                    onPress={() => void handleLoadTrades()}
                  />
                </View>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <FieldInput label="Offer amount" placeholder="5" value={offerAmount()} onChange={(v) => offerAmount.set(v)} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <FieldInput label="Offer price" placeholder="0.2" value={offerPrice()} onChange={(v) => offerPrice.set(v)} />
                  </View>
                </View>
                <FresnicaButton
                  label="Prepare Offer"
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
                      subtitle={`Order book: ${ob().bids.length} bids / ${ob().asks.length} asks`}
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
                      title="Recent Trades"
                      subtitle={`Recent trades: ${pt().trades.length} records`}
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
                      title="Offer Review"
                      rows={[
                        { label: "Summary", value: prep().review.summary },
                        ...(() => {
                          try {
                            const rp = rationalPrice(offerPrice());
                            return [{ label: "Normalized price", value: offerDisplayPrice(rp, baseAsset().split(":")[0] ?? "BASE", counterAsset().split(":")[0] ?? "QUOTE") }];
                          } catch {
                            return [];
                          }
                        })(),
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
                        label="Sign & Submit Offer"
                        icon="shieldCheck"
                        disabled={busy() || isMainnetLocked()}
                        onPress={() => void handleSubmitOffer()}
                      />
                      <If when={canUseBiometricTxSigning()}>
                        <FresnicaButton
                          label="Sign Offer with Biometrics"
                          icon="fingerprint"
                          variant="secondary"
                          disabled={busy() || isMainnetLocked()}
                          onPress={() => void handleSubmitOfferBio()}
                        />
                      </If>
                    </FresnicaCard>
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
                    title="Soroban Contract ABI"
                    subtitle="Inspect exported contract functions via Stellar RPC"
                  />
                </View>
                <FieldInput
                  label="Contract ID (C...)"
                  placeholder="C..."
                  value={contractId()}
                  onChange={(v) => contractId.set(v)}
                />
                <FresnicaButton
                  label="Inspect contract ABI"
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
                              subtitle={fn().outputs.length > 0 ? `Returns: ${fn().outputs.join(", ")}` : "Void return"}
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
                    title="SEP-53 Message Signing"
                    subtitle="Create an off-chain Ed25519 signature for authentication challenges"
                  />
                </View>
                <FieldInput
                  label="Message to sign"
                  placeholder="Challenge text"
                  value={sep53Message()}
                  onChange={(v) => sep53Message.set(v)}
                />
                <FieldInput
                  label="Signing passcode"
                  placeholder="Enter wallet passcode"
                  value={passcode()}
                  masked={true}
                  onChange={(v) => passcode.set(v)}
                />
                <FresnicaButton
                  label="Sign SEP-53 Message"
                  icon="keyRound"
                  onPress={handleSignSep53}
                />
                <If when={canUseBiometricTxSigning()}>
                  <FresnicaButton
                    label="Sign SEP-53 with Biometrics"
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
                          label="Copy signature"
                          icon="copy"
                          variant="secondary"
                          compact={true}
                          onPress={() => {
                            void Clipboard.writeText(r().signature);
                            statusBanner.set("Copied SEP-53 signature");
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
    </View>
  );
}
