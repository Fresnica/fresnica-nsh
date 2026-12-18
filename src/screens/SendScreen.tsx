import { Picker, Text, View, signal } from "nsh";
import { Camera } from "nsh-extra";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import {
  contacts,
  decodeQrFromPickedFile,
  inspectContractAbi,
  loadOrderBook,
  network,
  palette,
  parseSep7Uri,
  prepareOfferOp,
  preparePaymentOp,
  prepareTrustlineOp,
  selectedWallet,
  sendMode,
  shortAddress,
  signSep53Message,
  submitOfferOp,
  submitPaymentOp,
  submitTrustlineOp,
} from "../state/wallet";
import type {
  ContractInterfaceInfo,
  OfferReview,
  OrderBookSnapshot,
  PaymentReview,
  Sep53SignatureResult,
  TrustlineReview,
} from "../types";

type OpMode = "payment" | "trustline" | "sdex" | "contract" | "sep53";

export function SendScreen() {
  const opMode = signal<OpMode>("payment");

  // Payment fields
  const destination = signal("");
  const amount = signal("");
  const memo = signal("");
  const paymentPrep = signal<{ prepId: string; review: PaymentReview } | null>(null);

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
  const offerPrep = signal<{ prepId: string; review: OfferReview } | null>(null);

  // Soroban contract inspection
  const contractId = signal("");
  const contractInfo = signal<ContractInterfaceInfo | null>(null);

  // SEP-53 offline signing
  const sep53Message = signal("");
  const sep53Result = signal<Sep53SignatureResult | null>(null);

  // Signing & feedback
  const passcode = signal("");
  const reviewError = signal<string | null>(null);
  const opOutput = signal<string | null>(null);
  const busy = signal(false);

  const isMainnetLocked = () => network() === "mainnet";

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
    paymentPrep.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      const prep = await preparePaymentOp(destination(), amount(), memo());
      paymentPrep.set(prep);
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
    opOutput.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.amount} ${prep.review.asset} -> ${shortAddress(prep.review.destination)}`;
      const res = await submitPaymentOp(prep.prepId, passcode(), summary);
      passcode.set("");
      paymentPrep.set(null);
      opOutput.set(`Submitted to Testnet! Ledger ${res.ledger ?? "?"} · Hash ${res.hash}`);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareTrustline = async () => {
    reviewError.set(null);
    opOutput.set(null);
    trustPrep.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      const prep = await prepareTrustlineOp(trustAsset(), trustAction(), trustLimit());
      trustPrep.set(prep);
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
    opOutput.set(null);
    busy.set(true);
    try {
      const res = await submitTrustlineOp(
        prep.prepId,
        passcode(),
        `${prep.review.operation} ${prep.review.asset}`,
      );
      passcode.set("");
      trustPrep.set(null);
      opOutput.set(`Trustline submitted! Ledger ${res.ledger ?? "?"} · Hash ${res.hash}`);
    } catch (err) {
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

  const handlePrepareOffer = async () => {
    reviewError.set(null);
    opOutput.set(null);
    offerPrep.set(null);
    if (isMainnetLocked()) {
      reviewError.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      const prep = await prepareOfferOp(
        offerSide(),
        baseAsset(),
        counterAsset(),
        offerAmount(),
        offerPrice(),
      );
      offerPrep.set(prep);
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
    opOutput.set(null);
    busy.set(true);
    try {
      const res = await submitOfferOp(prep.prepId, passcode(), prep.review.summary);
      passcode.set("");
      offerPrep.set(null);
      opOutput.set(`Offer submitted! Ledger ${res.ledger ?? "?"} · Hash ${res.hash}`);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleInspectContract = async () => {
    reviewError.set(null);
    opOutput.set(null);
    busy.set(true);
    try {
      contractInfo.set(await inspectContractAbi(contractId()));
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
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
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <SectionTitle
          title="Send, Trade & Sign"
          subtitle={
            selectedWallet()
              ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
              : "No wallet selected"
          }
        />
        <SecondaryButton label="Back to Home" onPress={() => sendMode.set(false)} />
      </View>

      <If when={isMainnetLocked()}>
        <Card gap={6}>
          <Text style={{ color: palette().accentOrange, fontSize: 13, fontWeight: "700" }}>
            Mainnet submission is locked in preview builds
          </Text>
          <Text style={{ color: palette().contentSecondary, fontSize: 12 }}>
            Switch to Testnet in Settings to prepare and submit payments, trustlines, or SDEX offers.
          </Text>
        </Card>
      </If>

      <Card gap={10}>
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          <SecondaryButton
            label={opMode() === "payment" ? "Payment ✓" : "Payment"}
            onPress={() => opMode.set("payment")}
          />
          <SecondaryButton
            label={opMode() === "trustline" ? "Trustline ✓" : "Trustline"}
            onPress={() => opMode.set("trustline")}
          />
          <SecondaryButton
            label={opMode() === "sdex" ? "SDEX ✓" : "SDEX"}
            onPress={() => opMode.set("sdex")}
          />
          <SecondaryButton
            label={opMode() === "contract" ? "Contract ✓" : "Contract"}
            onPress={() => opMode.set("contract")}
          />
          <SecondaryButton
            label={opMode() === "sep53" ? "SEP-53 Sign ✓" : "SEP-53 Sign"}
            onPress={() => opMode.set("sep53")}
          />
        </View>

        <If when={opMode() === "payment"}>
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <SecondaryButton label="Scan Camera QR" onPress={() => void handleCameraQr()} />
              <SecondaryButton label="Pick QR Photo" onPress={() => void handlePickQrPhoto()} />
            </View>

            <If when={contacts().length > 0}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                  Address Book
                </Text>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  <Each of={contacts()} key={(c) => c.name}>
                    {(c) => (
                      <SecondaryButton
                        label={c().name}
                        onPress={() => {
                          destination.set(c().address);
                          if (c().memo) memo.set(c().memo!);
                        }}
                      />
                    )}
                  </Each>
                </View>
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
            <FieldInput
              label="Amount (XLM)"
              placeholder="10"
              value={amount()}
              onChange={(v) => amount.set(v)}
            />
            <FieldInput
              label="Memo (optional)"
              placeholder="Payment reference"
              value={memo()}
              onChange={(v) => memo.set(v)}
            />
            <PrimaryButton
              label={busy() ? "Preparing..." : "Prepare Payment"}
              disabled={busy()}
              onPress={() => void handlePreparePayment()}
            />

            <If when={paymentPrep()}>
              {(prep) => (
                <View
                  style={{
                    borderTopWidth: 1,
                    borderColor: palette().border,
                    paddingTop: 10,
                    gap: 8,
                  }}
                >
                  <SectionTitle
                    title="fresnica-client Payment Review"
                    subtitle={`${prep().review.operation} · fee ${prep().review.feeXlm} XLM · ${prep().review.network}`}
                  />
                  <Text style={{ fontSize: 12, color: palette().contentPrimary }}>
                    {`${prep().review.amount} ${prep().review.asset} -> ${prep().review.destination}`}
                  </Text>
                  <If when={prep().review.memo}>
                    {(m) => (
                      <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                        {`Memo: ${m()}`}
                      </Text>
                    )}
                  </If>
                  <FieldInput
                    label="Signing passcode"
                    placeholder="Enter wallet passcode"
                    value={passcode()}
                    masked={true}
                    onChange={(v) => passcode.set(v)}
                  />
                  <PrimaryButton
                    label="Sign & Submit (Testnet)"
                    disabled={busy() || isMainnetLocked()}
                    onPress={() => void handleSubmitPayment()}
                  />
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "trustline"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Asset (CODE:ISSUER)"
              placeholder="USDC:G..."
              value={trustAsset()}
              onChange={(v) => trustAsset.set(v)}
            />
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              <SecondaryButton
                label={trustAction() === "add" ? "Action: Add ✓" : "Action: Add"}
                onPress={() => trustAction.set("add")}
              />
              <SecondaryButton
                label={trustAction() === "limit" ? "Action: Set Limit ✓" : "Action: Set Limit"}
                onPress={() => trustAction.set("limit")}
              />
              <SecondaryButton
                label={trustAction() === "remove" ? "Action: Remove ✓" : "Action: Remove"}
                onPress={() => trustAction.set("remove")}
              />
            </View>
            <FieldInput
              label="Limit (optional)"
              placeholder="1000"
              value={trustLimit()}
              onChange={(v) => trustLimit.set(v)}
            />
            <PrimaryButton
              label={busy() ? "Preparing..." : "Prepare Trustline"}
              disabled={busy()}
              onPress={() => void handlePrepareTrustline()}
            />

            <If when={trustPrep()}>
              {(prep) => (
                <View
                  style={{
                    borderTopWidth: 1,
                    borderColor: palette().border,
                    paddingTop: 10,
                    gap: 8,
                  }}
                >
                  <SectionTitle
                    title="fresnica-client Trustline Review"
                    subtitle={`${prep().review.operation} · ${prep().review.asset} · fee ${prep().review.feeXlm} XLM`}
                  />
                  <FieldInput
                    label="Signing passcode"
                    placeholder="Enter wallet passcode"
                    value={passcode()}
                    masked={true}
                    onChange={(v) => passcode.set(v)}
                  />
                  <PrimaryButton
                    label="Sign & Submit Trustline"
                    disabled={busy() || isMainnetLocked()}
                    onPress={() => void handleSubmitTrustline()}
                  />
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "sdex"}>
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <SecondaryButton
                label={offerSide() === "buy" ? "Side: Buy ✓" : "Side: Buy"}
                onPress={() => offerSide.set("buy")}
              />
              <SecondaryButton
                label={offerSide() === "sell" ? "Side: Sell ✓" : "Side: Sell"}
                onPress={() => offerSide.set("sell")}
              />
            </View>
            <FieldInput
              label="Base asset"
              placeholder="XLM"
              value={baseAsset()}
              onChange={(v) => baseAsset.set(v)}
            />
            <FieldInput
              label="Counter asset (CODE:ISSUER)"
              placeholder="USDC:G..."
              value={counterAsset()}
              onChange={(v) => counterAsset.set(v)}
            />
            <FieldInput
              label="Offer amount"
              placeholder="10"
              value={offerAmount()}
              onChange={(v) => offerAmount.set(v)}
            />
            <FieldInput
              label="Offer price"
              placeholder="1.0"
              value={offerPrice()}
              onChange={(v) => offerPrice.set(v)}
            />
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <SecondaryButton label="Load Order Book" onPress={() => void handleLoadOrderBook()} />
              <PrimaryButton
                label={busy() ? "Preparing..." : "Prepare Offer"}
                disabled={busy()}
                onPress={() => void handlePrepareOffer()}
              />
            </View>

            <If when={orderBook()}>
              {(ob) => (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: palette().contentPrimary }}>
                    {`Order Book ${ob().base}/${ob().counter}: ${ob().bids.length} bids · ${ob().asks.length} asks`}
                  </Text>
                </View>
              )}
            </If>

            <If when={offerPrep()}>
              {(prep) => (
                <View
                  style={{
                    borderTopWidth: 1,
                    borderColor: palette().border,
                    paddingTop: 10,
                    gap: 8,
                  }}
                >
                  <SectionTitle
                    title="fresnica-client SDEX Offer Review"
                    subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`}
                  />
                  <FieldInput
                    label="Signing passcode"
                    placeholder="Enter wallet passcode"
                    value={passcode()}
                    masked={true}
                    onChange={(v) => passcode.set(v)}
                  />
                  <PrimaryButton
                    label="Sign & Submit Offer"
                    disabled={busy() || isMainnetLocked()}
                    onPress={() => void handleSubmitOffer()}
                  />
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "contract"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Contract ID (C...)"
              placeholder="C..."
              value={contractId()}
              onChange={(v) => contractId.set(v)}
            />
            <PrimaryButton
              label={busy() ? "Inspecting..." : "Inspect Contract ABI"}
              disabled={busy()}
              onPress={() => void handleInspectContract()}
            />
            <If when={contractInfo()}>
              {(info) => (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: palette().contentPrimary }}>
                    {`Contract ${shortAddress(info().contractId)} (${info().functions.length} functions)`}
                  </Text>
                  <Each of={info().functions} key={(f) => f.name}>
                    {(fnItem) => (
                      <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                        {`${fnItem().name}(${fnItem().outputs.join(", ")})`}
                      </Text>
                    )}
                  </Each>
                </View>
              )}
            </If>
          </View>
        </If>

        <If when={opMode() === "sep53"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Message to sign"
              placeholder="Hello Stellar"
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
            <PrimaryButton label="Sign SEP-53 Message" onPress={handleSignSep53} />
            <If when={sep53Result()}>
              {(sig) => (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: "600", color: palette().positive }}>
                    {`Signed by ${shortAddress(sig().signerPublicKey)}`}
                  </Text>
                  <Text style={{ fontSize: 11, color: palette().contentSecondary }}>
                    {sig().signature}
                  </Text>
                </View>
              )}
            </If>
          </View>
        </If>
      </Card>

      <If when={reviewError()}>
        {(err) => (
          <Card>
            <Text style={{ color: palette().negative, fontSize: 12 }}>{err()}</Text>
          </Card>
        )}
      </If>

      <If when={opOutput()}>
        {(msg) => (
          <Card>
            <Text style={{ color: palette().positive, fontSize: 12 }}>{msg()}</Text>
          </Card>
        )}
      </If>
    </View>
  );
}
