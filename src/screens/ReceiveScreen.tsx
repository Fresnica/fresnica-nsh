import { Scroll, Clipboard, Image, Text, View, computed, effect, signal } from "nsh";
import { FresnicaQr } from "fresnica/native";
import { Share } from "nsh-extra";
import { t } from "../i18n";
import { globalScannerOpen, homeStack, requestInitialScan } from "../state/navigation";
import {
  appTheme,
  buildSep7PayUri,
  network,
  selectedWallet,
  shortAddress,
  statusBanner,
  walletDisplayName,
} from "../state/wallet";
import {
  CopyAddressButton,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  SubpageHeader,
} from "../ui/components";

export function ReceiveScreen() {
  const amount = signal("");
  const memo = signal("");
  effect(() => {
    if (requestInitialScan()) {
      queueMicrotask(() => {
        requestInitialScan.set(false);
        globalScannerOpen.set(true);
      });
    }
  });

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
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("home.receive")}
        onBack={() => homeStack.pop()}
      />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <If when={selectedWallet()}>
            {(w) => (
              <FresnicaCard gap={14}>
                <View style={{ alignItems: "center", gap: 2 }}>
                  <Text style={{ fontSize: 18, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {walletDisplayName(w())}
                  </Text>
                  <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                    {network() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                  </Text>
                </View>

                <If when={qrSvgUri()}>
                  {(uri) => (
                    <View style={{ alignItems: "center", paddingVertical: 4 }}>
                      <View
                        style={{
                          padding: 14,
                          borderRadius: 16,
                          backgroundColor: "#FFFFFF",
                          borderWidth: 1,
                          borderColor: appTheme().colors.separatorSubtle,
                        }}
                      >
                        <Image
                          src={uri()}
                          style={{ width: 210, height: 210 }}
                        />
                      </View>
                    </View>
                  )}
                </If>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderRadius: 12,
                    backgroundColor: appTheme().colors.surfaceMuted,
                  }}
                >
                  <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: appTheme().colors.textPrimary }}>
                    {w().address}
                  </Text>
                  <CopyAddressButton address={w().address} />
                </View>

                <Text style={{ fontSize: 11, lineHeight: 16, color: appTheme().colors.textTertiary }}>
                  {payUri()}
                </Text>

                <FieldInput
                  label={t("receive.amountOptional")}
                  placeholder="e.g. 25"
                  value={amount()}
                  onChange={(v) => amount.set(v)}
                />
                <FieldInput
                  label={t("receive.memoOptional")}
                  placeholder={t("receive.memoPlaceholder")}
                  value={memo()}
                  onChange={(v) => memo.set(v)}
                />

                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("common.copyAddress")}
                      icon="copy"
                      variant="secondary"
                      onPress={() => {
                        void Clipboard.writeText(w().address);
                        statusBanner.set(`Copied ${shortAddress(w().address)}`);
                      }}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("receive.shareLink")}
                      icon="share2"
                      variant="secondary"
                      onPress={() => {
                        void Share.show({ title: t("receive.shareTitle"), text: payUri() }).catch(() => {
                          void Clipboard.writeText(payUri());
                          statusBanner.set(t("receive.copiedShareFallback"));
                        });
                      }}
                    />
                  </View>
                </View>
                <FresnicaButton
                  label={t("receive.copyPayLink")}
                  icon="copy"
                  variant="primary"
                  onPress={() => {
                    void Clipboard.writeText(payUri());
                    statusBanner.set(t("receive.copiedSep7"));
                  }}
                />
              </FresnicaCard>
            )}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
