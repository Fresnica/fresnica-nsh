import { Picker, Text, View, signal } from "nsh";
import { Camera } from "nsh-extra";
import { FresnicaTx } from "fresnica/native";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import { networkPassphrase } from "../horizon";
import {
  claimables,
  contacts,
  decodeQrFromPickedFile,
  network,
  palette,
  selectedAccount,
  sendMode,
  shortAddress,
  signAndSubmitTestnetXdr,
  snapshot,
} from "../state/wallet";
import type { InspectedTransaction, TxBuildResult } from "../types";

type OpMode = "payment" | "trustline" | "swap" | "offer" | "claim";

export function SendScreen() {
  const opMode = signal<OpMode>("payment");

  // Payment / common fields
  const destination = signal("");
  const amount = signal("");
  const memo = signal("");
  const createAccountFlag = signal(false);

  // Asset / Trustline / Swap / Offer / Claim fields
  const assetCode = signal("USDC");
  const assetIssuer = signal("");
  const trustLimit = signal("");
  const swapMin = signal("");
  const offerPrice = signal("1.0");
  const offerId = signal("0");
  const claimBalanceId = signal("");

  // Built XDR & review state
  const builtTx = signal<TxBuildResult | null>(null);
  const inspected = signal<InspectedTransaction | null>(null);
  const passcode = signal("");
  const reviewError = signal<string | null>(null);
  const txOutput = signal<string | null>(null);
  const submitting = signal(false);

  const applySep7OrAddress = (rawText: string) => {
    const parsed = JSON.parse(FresnicaTx.parseSep7Uri(rawText)) as {
      destination: string;
      amount?: string | null;
      memo?: string | null;
    };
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

  const handleBuildXdr = () => {
    const acct = selectedAccount();
    if (!acct) {
      reviewError.set("No account selected");
      return;
    }
    const seq = snapshot()?.sequence ?? "0";
    const netPass = networkPassphrase(network());
    reviewError.set(null);
    txOutput.set(null);
    try {
      let rawResult: string;
      if (opMode() === "payment") {
        rawResult = FresnicaTx.buildPaymentXdr(
          JSON.stringify({
            sourceAddress: acct.address,
            sequence: seq,
            destination: destination().trim(),
            amount: amount().trim(),
            createAccount: createAccountFlag(),
            memoType: memo().trim() ? "text" : "none",
            memoValue: memo().trim() || undefined,
            networkPassphrase: netPass,
          }),
        );
      } else if (opMode() === "trustline") {
        rawResult = FresnicaTx.buildChangeTrustXdr(
          JSON.stringify({
            sourceAddress: acct.address,
            sequence: seq,
            asset: { code: assetCode().trim(), issuer: assetIssuer().trim() },
            limit: trustLimit().trim() || undefined,
            networkPassphrase: netPass,
          }),
        );
      } else if (opMode() === "swap") {
        rawResult = FresnicaTx.buildSwapXdr(
          JSON.stringify({
            sourceAddress: acct.address,
            sequence: seq,
            sendAsset: { code: "XLM" },
            sendAmount: amount().trim(),
            destAsset: { code: assetCode().trim(), issuer: assetIssuer().trim() },
            destMin: swapMin().trim(),
            networkPassphrase: netPass,
          }),
        );
      } else if (opMode() === "offer") {
        rawResult = FresnicaTx.buildManageOfferXdr(
          JSON.stringify({
            sourceAddress: acct.address,
            sequence: seq,
            selling: { code: "XLM" },
            buying: { code: assetCode().trim(), issuer: assetIssuer().trim() },
            amount: amount().trim(),
            price: offerPrice().trim(),
            offerId: Number(offerId().trim() || "0"),
            networkPassphrase: netPass,
          }),
        );
      } else {
        rawResult = FresnicaTx.buildClaimBalanceXdr(
          JSON.stringify({
            sourceAddress: acct.address,
            sequence: seq,
            balanceIdHex: claimBalanceId().trim(),
            networkPassphrase: netPass,
          }),
        );
      }
      const res = JSON.parse(rawResult) as TxBuildResult;
      const decoded = JSON.parse(
        FresnicaTx.inspectTransactionXdr(res.unsignedXdr, netPass),
      ) as InspectedTransaction;
      builtTx.set(res);
      inspected.set(decoded);
    } catch (err) {
      builtTx.set(null);
      inspected.set(null);
      reviewError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSign = async (submitToNetwork: boolean) => {
    const tx = builtTx();
    if (!tx) {
      reviewError.set("Build an unsigned transaction first");
      return;
    }
    submitting.set(true);
    reviewError.set(null);
    txOutput.set(null);
    const res = await signAndSubmitTestnetXdr(
      tx.unsignedXdr,
      passcode(),
      opMode(),
      tx.summary,
      submitToNetwork,
    );
    submitting.set(false);
    if (!res.ok) {
      reviewError.set(res.error ?? "Transaction failed");
      return;
    }
    passcode.set("");
    txOutput.set(
      submitToNetwork
        ? `Submitted to Testnet! Hash: ${res.hash} (ledger ${res.ledger ?? "?"})`
        : `Signed locally: ${res.signedXdr?.slice(0, 48)}...`,
    );
  };

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <SectionTitle
          title="Transaction Builder & Review"
          subtitle={
            selectedAccount()
              ? `${selectedAccount()!.label} · ${shortAddress(selectedAccount()!.address)}`
              : "No account selected"
          }
        />
        <SecondaryButton label="Back to Home" onPress={() => sendMode.set(false)} />
      </View>

      <If when={network() === "mainnet"}>
        <Card>
          <Text style={{ color: palette().warning, fontWeight: "700" }}>
            Mainnet is locked in read-only preview mode. Building XDR works; signing/submission is restricted to Testnet.
          </Text>
        </Card>
      </If>

      <Card gap={10}>
        <SectionTitle title="Operation & QR Ingress" />
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          {(["payment", "trustline", "swap", "offer", "claim"] as OpMode[]).map((m) => (
            <SecondaryButton
              label={opMode() === m ? `${m} ✓` : m}
              onPress={() => {
                opMode.set(m);
                builtTx.set(null);
                inspected.set(null);
              }}
            />
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <SecondaryButton label="Scan QR (Camera)" onPress={() => void handleCameraQr()} />
          <SecondaryButton label="Pick QR Photo" onPress={() => void handlePickQrPhoto()} />
        </View>

        <If when={opMode() === "payment"}>
          <View style={{ gap: 8 }}>
            <FieldInput
              label="Destination address"
              placeholder="G... or web+stellar:pay?..."
              value={destination()}
              onChange={(v) => {
                if (v.startsWith("web+stellar:")) {
                  try {
                    applySep7OrAddress(v);
                    return;
                  } catch {
                    // Fall through to normal text
                  }
                }
                destination.set(v);
              }}
            />
            <If when={contacts().length > 0}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                  Contacts:
                </Text>
                <Each of={contacts()} key={(c) => c.id}>
                  {(c) => (
                    <SecondaryButton
                      label={`${c().name} (${shortAddress(c().address)})`}
                      onPress={() => {
                        destination.set(c().address);
                        if (c().memoValue) memo.set(c().memoValue ?? "");
                      }}
                    />
                  )}
                </Each>
              </View>
            </If>
            <FieldInput
              label="Amount (XLM)"
              placeholder="1.5"
              value={amount()}
              onChange={(v) => amount.set(v)}
            />
            <FieldInput
              label="Memo (optional)"
              placeholder="Text memo"
              value={memo()}
              onChange={(v) => memo.set(v)}
            />
            <SecondaryButton
              label={createAccountFlag() ? "Op: CreateAccount (unfunded dest) ✓" : "Op: Payment (standard)"}
              onPress={() => createAccountFlag.set(!createAccountFlag())}
            />
          </View>
        </If>

        <If when={opMode() === "trustline" || opMode() === "swap" || opMode() === "offer"}>
          <View style={{ gap: 8 }}>
            <FieldInput
              label="Asset code"
              placeholder="USDC"
              value={assetCode()}
              onChange={(v) => assetCode.set(v)}
            />
            <FieldInput
              label="Asset issuer (G...)"
              placeholder="G..."
              value={assetIssuer()}
              onChange={(v) => assetIssuer.set(v)}
            />
            <If when={opMode() === "trustline"}>
              <FieldInput
                label="Trust limit (optional, 0 to remove)"
                placeholder="10000"
                value={trustLimit()}
                onChange={(v) => trustLimit.set(v)}
              />
            </If>
            <If when={opMode() === "swap" || opMode() === "offer"}>
              <FieldInput
                label="Sell XLM amount"
                placeholder="10"
                value={amount()}
                onChange={(v) => amount.set(v)}
              />
            </If>
            <If when={opMode() === "swap"}>
              <FieldInput
                label="Minimum receive amount"
                placeholder="1.0"
                value={swapMin()}
                onChange={(v) => swapMin.set(v)}
              />
            </If>
            <If when={opMode() === "offer"}>
              <View style={{ gap: 8 }}>
                <FieldInput
                  label="Price"
                  placeholder="0.25"
                  value={offerPrice()}
                  onChange={(v) => offerPrice.set(v)}
                />
                <FieldInput
                  label="Offer ID (0 for new)"
                  placeholder="0"
                  value={offerId()}
                  onChange={(v) => offerId.set(v)}
                />
              </View>
            </If>
          </View>
        </If>

        <If when={opMode() === "claim"}>
          <View style={{ gap: 8 }}>
            <FieldInput
              label="Claimable balance ID hex"
              placeholder="00000000..."
              value={claimBalanceId()}
              onChange={(v) => claimBalanceId.set(v)}
            />
            <If when={claimables().length > 0}>
              <Each of={claimables()} key={(cb) => cb.id}>
                {(cb) => (
                  <SecondaryButton
                    label={`Use ${cb().amount} (${cb().id.slice(0, 12)}...)`}
                    onPress={() => claimBalanceId.set(cb().id)}
                  />
                )}
              </Each>
            </If>
          </View>
        </If>

        <PrimaryButton label="Build unsigned XDR" onPress={handleBuildXdr} />
      </Card>

      <If when={inspected()}>
        {(rev) => (
          <Card gap={8}>
            <SectionTitle
              title="Rust XDR Review"
              subtitle={`Hash: ${rev().txHashHex.slice(0, 16)}... · Fee: ${rev().feeStroops} stroops`}
            />
            <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
              {`Seq: ${rev().sequence} · Memo: ${rev().memo} · Sigs: ${rev().signatureCount}`}
            </Text>
            <Each of={rev().operations} key={(op, idx) => `${idx}:${op.summary}`}>
              {(op) => (
                <Text style={{ fontSize: 13, fontWeight: "600", color: palette().contentPrimary }}>
                  {`• ${op().summary}`}
                </Text>
              )}
            </Each>

            <If
              when={selectedAccount()?.protected && network() === "testnet"}
              else={
                <Text style={{ fontSize: 12, color: palette().contentMuted }}>
                  {selectedAccount()?.protected
                    ? "Switch to Testnet to sign and submit."
                    : "Watch-only accounts remain unsigned."}
                </Text>
              }
            >
              <View style={{ gap: 8, paddingTop: 4 }}>
                <FieldInput
                  label="Signing passcode"
                  placeholder="Enter wallet passcode"
                  value={passcode()}
                  masked={true}
                  onChange={(v) => passcode.set(v)}
                />
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <PrimaryButton
                    label={submitting() ? "Submitting..." : "Sign & Submit (Testnet)"}
                    disabled={submitting()}
                    onPress={() => void handleSign(true)}
                  />
                  <SecondaryButton
                    label="Sign locally only"
                    onPress={() => void handleSign(false)}
                  />
                </View>
              </View>
            </If>
          </Card>
        )}
      </If>

      <If when={reviewError()}>
        {(err) => (
          <Card>
            <Text style={{ color: palette().negative, fontWeight: "600" }}>{err()}</Text>
          </Card>
        )}
      </If>

      <If when={txOutput()}>
        {(out) => (
          <Card>
            <Text style={{ color: palette().positive, fontWeight: "600" }}>{out()}</Text>
          </Card>
        )}
      </If>
    </View>
  );
}
