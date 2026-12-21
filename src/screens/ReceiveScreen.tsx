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
  AccountAvatar,
  AmountHeroBox,
  CopyAddressButton,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  SegmentedControl,
  SubpageHeader,
} from "../ui/components";

export function ReceiveScreen() {
  const amountMode = signal<"open" | "fixed">("open");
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
        amount: amountMode() === "fixed" ? (amount().trim() || undefined) : undefined,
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
              <View style={{ gap: 14 }}>
                {/* Account Identity Card (ref-mobile RequestFormScreen) */}
                <FresnicaCard padding={12}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <AccountAvatar address={w().address} size={40} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                        {walletDisplayName(w())}
                      </Text>
                      <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                        {shortAddress(w().address)} · {network() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                      </Text>
                    </View>
                  </View>
                </FresnicaCard>

                {/* Open vs Fixed amount toggle */}
                <SegmentedControl
                  selected={amountMode()}
                  options={[
                    { id: "open", label: t("request.amountOpen") },
                    { id: "fixed", label: t("request.amountFixed") },
                  ]}
                  onSelect={(v) => {
                    const next = v === "fixed" ? "fixed" : "open";
                    amountMode.set(next);
                    if (next === "open") amount.set("");
                  }}
                />

                <If when={amountMode() === "fixed"}>
                  <AmountHeroBox
                    label={t("receive.amountOptional")}
                    accessibilityLabel={t("receive.amountOptional")}
                    value={amount()}
                    placeholder="0"
                    onChange={(v) => amount.set(v)}
                    trailing={
                      <View
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 999,
                          backgroundColor: appTheme().colors.surfaceMuted,
                        }}
                      >
                        <Text style={{ fontSize: 13, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                          XLM
                        </Text>
                      </View>
                    }
                  />
                </If>

                {/* QR Panel Card */}
                <FresnicaCard gap={12}>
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

                  <View
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderRadius: 10,
                      backgroundColor: appTheme().colors.surfaceMuted,
                    }}
                  >
                    <Text style={{ fontSize: 11, lineHeight: 16, color: appTheme().colors.textSecondary }}>
                      {payUri()}
                    </Text>
                  </View>

                  <FieldInput
                    label={t("receive.memoOptional")}
                    placeholder={t("receive.memoPlaceholder")}
                    value={memo()}
                    onChange={(v) => memo.set(v)}
                  />

                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <FresnicaButton
                        label={t("request.copyLink")}
                        icon="copy"
                        variant="primary"
                        onPress={() => {
                          void Clipboard.writeText(payUri());
                          statusBanner.set(t("receive.copiedSep7"));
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
                </FresnicaCard>
              </View>
            )}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
