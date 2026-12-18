import { Clipboard, Image, Text, View, computed, signal } from "nsh";
import { FresnicaQr } from "fresnica/native";
import { Card, FieldInput, SecondaryButton, SectionTitle } from "../components/Ui";
import {
  buildSep7PayUri,
  network,
  palette,
  receiveMode,
  selectedWallet,
  shortAddress,
  statusBanner,
} from "../state/wallet";

export function ReceiveScreen() {
  const amount = signal("");
  const memo = signal("");

  const payUri = computed(() => {
    const w = selectedWallet();
    if (!w) return "";
    try {
      return buildSep7PayUri({
        destination: w.address,
        amount: amount().trim() || undefined,
        memo: memo().trim() || undefined,
        network: network(),
      });
    } catch {
      return w.address;
    }
  });

  const qrSvgUri = computed(() => {
    const uri = payUri();
    if (!uri) return "";
    try {
      return FresnicaQr.generateSvgDataUri(uri, 220);
    } catch {
      return "";
    }
  });

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <SectionTitle
          title="Receive & Payment QR"
          subtitle={
            selectedWallet()
              ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
              : "No wallet selected"
          }
        />
        <SecondaryButton label="Back to Home" onPress={() => receiveMode.set(false)} />
      </View>

      <If when={selectedWallet()}>
        {(w) => (
          <Card gap={12}>
            <If when={qrSvgUri()}>
              {(uri) => (
                <View style={{ alignItems: "center", paddingVertical: 8 }}>
                  <Image
                    src={uri()}
                    style={{ width: 220, height: 220, borderRadius: 8 }}
                  />
                </View>
              )}
            </If>

            <Text style={{ fontSize: 12, color: palette().contentPrimary }}>
              {payUri()}
            </Text>

            <FieldInput
              label="Requested amount (optional)"
              placeholder="e.g. 25"
              value={amount()}
              onChange={(v) => amount.set(v)}
            />
            <FieldInput
              label="Requested memo (optional)"
              placeholder="Order ID or note"
              value={memo()}
              onChange={(v) => memo.set(v)}
            />

            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <SecondaryButton
                label="Copy address"
                onPress={() => {
                  void Clipboard.writeText(w().address);
                  statusBanner.set(`Copied ${shortAddress(w().address)}`);
                }}
              />
              <SecondaryButton
                label="Copy payment link"
                onPress={() => {
                  void Clipboard.writeText(payUri());
                  statusBanner.set("Copied SEP-0007 payment link");
                }}
              />
            </View>
          </Card>
        )}
      </If>
    </View>
  );
}
