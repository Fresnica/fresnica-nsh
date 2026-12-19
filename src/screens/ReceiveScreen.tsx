import { Clipboard, Image, Text, View, computed, signal } from "nsh";
import { FresnicaQr } from "fresnica/native";
import { Share } from "nsh-extra";
import {
  appTheme,
  buildSep7PayUri,
  network,
  receiveMode,
  selectedWallet,
  shortAddress,
  statusBanner,
} from "../state/wallet";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  Header,
} from "../ui/components";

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
      <Header
        eyebrow="SEP-0007"
        title="Receive & Payment QR"
        subtitle={
          selectedWallet()
            ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
            : "No wallet selected"
        }
        leading={
          <FresnicaButton
            label="Back"
            variant="ghost"
            compact={true}
            onPress={() => receiveMode.set(false)}
          />
        }
      />

      <If when={selectedWallet()}>
        {(w) => (
          <FresnicaCard gap={12}>
            <If when={qrSvgUri()}>
              {(uri) => (
                <View style={{ alignItems: "center", paddingVertical: 8 }}>
                  <Image
                    src={uri()}
                    style={{ width: 220, height: 220, borderRadius: appTheme().radii.md }}
                  />
                </View>
              )}
            </If>

            <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>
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
              <FresnicaButton
                label="Copy address"
                variant="secondary"
                compact={true}
                onPress={() => {
                  void Clipboard.writeText(w().address);
                  statusBanner.set(`Copied ${shortAddress(w().address)}`);
                }}
              />
              <FresnicaButton
                label="Copy payment link"
                variant="primary"
                compact={true}
                onPress={() => {
                  void Clipboard.writeText(payUri());
                  statusBanner.set("Copied SEP-0007 payment link");
                }}
              />
              <FresnicaButton
                label="Share link"
                variant="secondary"
                compact={true}
                onPress={() => {
                  void Share.show({ title: "Fresnica Payment Request", text: payUri() }).catch(() => {
                    void Clipboard.writeText(payUri());
                    statusBanner.set("Copied payment link (share sheet unavailable)");
                  });
                }}
              />
            </View>
          </FresnicaCard>
        )}
      </If>
    </View>
  );
}
