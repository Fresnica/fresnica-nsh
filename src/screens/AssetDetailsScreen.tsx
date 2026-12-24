// Full-page AssetDetailsScreen aligned 1:1 with ref-mobile/src/features/home/AssetDetailsScreen.tsx
import { Scroll, Text, View, signal, effect, cleanup, type JSX } from "nsh";
import { t } from "../i18n";
import {
  homeStack,
  receiveSheetOpen,
  selectedAssetIdentity,
  sendPrefillAsset,
  swapPrefillAsset,
} from "../state/navigation";
import { canRemoveIssuedBalance, canSendBalance } from "../core/ref/assetDetails";
import { projectCreditBalanceAvailability } from "../core/ref/creditBalanceAvailability";
import {
  appTheme,
  balanceSnapshot,
  balanceLoading,
  ledgerReadScopeKey,
  refreshHorizon,
  estimateFiat,
  favoriteAssetKeys,
  nativeBalanceBreakdown,
  fiatCurrency,
  formatDisplayAmount,
  formatFiatDisplay,
  freshXlmQuote,
  hideHomeBalances,
  network,
  selectedWallet,
  shortAddress,
  statusBanner,
  toggleFavoriteAsset,
} from "../state/wallet";
import {
  CopyAddressButton,
  BottomSheet,
  ListRow,
  FresnicaButton,
  GroupedCard,
  IconButton,
  ReviewDetails,
  StickyBottomBar,
  SubpageHeader,
  TokenAvatar,
} from "../ui/components";

function DetailRow(props: { label: string; value: string; mono?: boolean; trailing?: JSX.Element; last?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 50,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
      }}
    >
      <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textSecondary }}>
        {props.label}
      </Text>
      <Text
        style={{
          flex: 1,
          textAlign: "right",
          fontSize: props.mono ? 11 : 13,
          lineHeight: props.mono ? 15 : 18,
          fontWeight: "600",
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.value}
      </Text>
      <If when={props.trailing}>{(el) => el()}</If>
    </View>
  );
}

export function AssetDetailsScreen() {
  const openIssuer=signal<{address:string;scope:string}|null>(null);
  const visibleIssuer=()=>openIssuer()?.scope===ledgerReadScopeKey()?openIssuer()?.address:null;
  let lastScope=ledgerReadScopeKey();effect(()=>{const key=ledgerReadScopeKey();if(key!==lastScope){lastScope=key;queueMicrotask(()=>{if(key===ledgerReadScopeKey())openIssuer.set(null);});}});
  cleanup(()=>openIssuer.set(null));
  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("home.assetDetails")}
        onBack={() => {
          selectedAssetIdentity.set(null);
          homeStack.pop();
        }}
        trailing={
          <View style={{flexDirection:"row",gap:4}}><IconButton icon="refreshCw" accessibilityLabel={t("common.refresh")} disabled={balanceLoading()} onPress={()=>void refreshHorizon({force:true})}/><If when={selectedAssetIdentity() && selectedAssetIdentity() !== "XLM"}><IconButton
              icon="star"
              size={19}
              color={
                favoriteAssetKeys().includes(selectedAssetIdentity() ?? "")
                  ? appTheme().colors.warning
                  : appTheme().colors.textSecondary
              }
              accessibilityLabel={
                favoriteAssetKeys().includes(selectedAssetIdentity() ?? "")
                  ? t("asset.unstar")
                  : t("asset.star")
              }
              onPress={() => {
                const id = selectedAssetIdentity();
                if (id && id !== "XLM") void toggleFavoriteAsset(id);
              }}
            /></If></View>
        }
      />

      <If when={selectedAssetIdentity()}>
        {(id) => {
          const isNative = () => id() === "XLM";
          const code = () => id().split(":")[0] ?? id();
          const issuer = () => (id().includes(":") ? (id().split(":")[1] ?? "") : "");
          const snap = () => balanceSnapshot();
          const line = () => snap()?.assets.find((a) => a.identity === id());
          const bal = () => snap()?.exists?(isNative()?snap()?.xlmBalance:line()?.balance):undefined;
          const fresh=()=>Boolean(snap()?.exists&&!snap()?.fromCache);
          const bd = () => (isNative() ? nativeBalanceBreakdown() : null);
          const creditLine = () =>
            !isNative() && issuer()
              ? (snap()?.balanceLines ?? []).find(
                  (l) => l.asset.kind === "credit" && l.asset.code === code() && l.asset.issuer === issuer(),
                ) ?? null
              : null;
          const creditAvail = () => {
            const cl = creditLine();
            return cl ? projectCreditBalanceAvailability(cl) : null;
          };
          const sendAllowed = () => fresh()&&Boolean(selectedWallet()?.protected)&&(isNative()?Boolean(bd()&&!/^(?:0+)(?:\.0+)?$/.test(bd()!.available)):Boolean(creditLine()&&canSendBalance(creditLine()!)));
          const removeAllowed = () => fresh()&&Boolean(selectedWallet()?.protected)&&(!isNative()&&creditLine()?canRemoveIssuedBalance(creditLine()!):false);
          const fiatText = () => {
            if (!isNative() || hideHomeBalances() || network()!=="mainnet") return null;
            const q = freshXlmQuote();
            if (!q) return null;
            const amount=bal();if(amount===undefined||!fresh())return null;
            const est = estimateFiat(amount, q.rate);
            return est ? `≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()}` : null;
          };

          return (
            <View style={{ flex: 1 }}>
              <Scroll style={{ flex: 1 }} refreshing={balanceLoading()} onRefresh={()=>void refreshHorizon({force:true})}>
                <View style={{ padding: 16, paddingBottom: 24, gap: 18 }}>
                  {/* Centered Hero (1:1 with ref-mobile AssetDetailsScreen) */}
                  <View style={{ alignItems: "center", paddingTop: 18, paddingBottom: 14, gap: 6 }}>
                    <TokenAvatar identity={id()} size={64} />
                    <Text style={{ fontSize: 22, lineHeight: 27, fontWeight: "800", color: appTheme().colors.textPrimary }}>
                      {code()}
                    </Text>
                    <Text style={{ fontSize: 30, lineHeight: 36, fontWeight: "800", color: appTheme().colors.textPrimary }}>
                      {hideHomeBalances()?"••••":bal()===undefined?"—":formatDisplayAmount(bal()!)}
                    </Text>
                    <If when={fiatText()}>
                      {(f) => (
                        <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                          {f()}
                        </Text>
                      )}
                    </If>
                    <Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>
                      {t("asset.currentNetworkBalance")}
                    </Text>
                  </View>

                  {/* Native XLM Reserve Breakdown */}
                  <If when={isNative() && bd()}>
                    <ReviewDetails
                      title={t("asset.reserveBreakdown")}
                      rows={(() => {
                        const b = bd()!;
                        return [
                          { label: t("asset.totalBalance"), value: hideHomeBalances() ? "••••" : `${formatDisplayAmount(b.total)} XLM` },
                          { label: t("asset.baseReserve"), value: `${formatDisplayAmount(b.accountMinimum)} XLM` },
                          {
                            label: `${t("asset.subentryReserve")} (${b.subentryCount + b.numSponsoring} × 0.5)`,
                            value: `${formatDisplayAmount(b.grossEntryReserve)} XLM`,
                          },
                          ...(b.numSponsored > 0
                            ? [{ label: `${t("asset.sponsorshipOffset")} (${b.numSponsored} × 0.5)`, value: `-${formatDisplayAmount(b.sponsorshipOffset)} XLM` }]
                            : []),
                          ...(b.sellingLiabilities !== "0.0000000"
                            ? [{ label: t("asset.sellingLiabilities"), value: `${formatDisplayAmount(b.sellingLiabilities)} XLM` }]
                            : []),
                          { label: t("asset.availableToSpend"), value: hideHomeBalances() ? "••••" : `${formatDisplayAmount(b.available)} XLM` },
                        ];
                      })()}
                    />
                  </If>

                  {/* Issued asset availability & trustline status */}
                  <If when={!isNative() && creditAvail()}>
                    <ReviewDetails
                      title={t("home.assetStatus")}
                      rows={(() => {
                        const ca = creditAvail()!;
                        const cl = creditLine();
                        return [
                          {
                            label: t("asset.availableToSpend"),
                            value: hideHomeBalances()
                              ? "••••"
                              : ca.available
                                ? `${formatDisplayAmount(ca.available)} ${code()}`
                                : "—",
                          },
                          { label: t("home.authorization"), value: t(`assets.availability.authorization.${ca.authorization}`) },
                          ...(cl?.limit ? [{ label: t("home.trustlineLimit"), value: formatDisplayAmount(cl.limit) }] : []),
                          ...(cl?.isClawbackEnabled ? [{ label: t("home.clawback"), value: t("common.enabled") }] : []),
                          { label: t("home.removable"), value: removeAllowed() ? t("common.yes") : t("home.removableNo") },
                        ];
                      })()}
                    />
                  </If>

                  {/* Asset Metadata Card (ref-mobile rows) */}
                  <GroupedCard>
                    <DetailRow
                      label={t("asset.type")}
                      value={isNative() ? t("asset.typeNative") : t("asset.typeIssued")}
                    />
                    <If when={!isNative() && Boolean(issuer())}>
                      <ListRow title={t("home.issuer")} value={shortAddress(issuer())} navigation onPress={()=>openIssuer.set({address:issuer(),scope:ledgerReadScopeKey()})}/>
                    </If>
                    <If when={selectedWallet()}>
                      {(w) => (
                        <DetailRow
                          label={t("asset.account")}
                          value={shortAddress(w().address)}
                          mono={true}
                        />
                      )}
                    </If>
                    <DetailRow
                      label={t("account.network")}
                      value={network() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                      last={true}
                    />
                  </GroupedCard>
                </View>
              </Scroll>

              <StickyBottomBar>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("home.send")}
                      icon="arrowUpRight"
                      disabled={!sendAllowed()}
                      onPress={() => {
                        const target = id();
                        selectedAssetIdentity.set(null);
                        sendPrefillAsset.set(target);
                        homeStack.setRoutes(["home", "send-form"]);
                      }}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("home.receive")}
                      variant="secondary"
                      icon="arrowDownLeft"
                      onPress={() => {
                        selectedAssetIdentity.set(null);
                        homeStack.popToRoot();
                        receiveSheetOpen.set(true);
                      }}
                    />
                  </View>
                </View>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("home.swap")}
                      variant="secondary"
                      icon="arrowLeftRight"
                      disabled={!sendAllowed()}
                      onPress={() => {
                        const target = id();
                        selectedAssetIdentity.set(null);
                        swapPrefillAsset.set(target);
                        homeStack.setRoutes(["home", "swap"]);
                      }}
                    />
                  </View>
                  <If when={!isNative()}>
                    <View style={{ flex: 1 }}>
                      <FresnicaButton
                        label={removeAllowed() ? t("asset.removeTrustline") : t("asset.manageTrustline")}
                        variant="secondary"
                        icon="layers"
                        onPress={() => {
                          selectedAssetIdentity.set(null);
                          homeStack.setRoutes(["home", "manage-assets"]);
                        }}
                      />
                    </View>
                  </If>
                </View>
              </StickyBottomBar>
            </View>
          );
        }}
      </If>
      <BottomSheet open={Boolean(visibleIssuer())} title={t("home.issuer")} onClose={()=>openIssuer.set(null)}>
        <If when={visibleIssuer()}>{address=><GroupedCard><View style={{padding:14,flexDirection:"row",alignItems:"center",gap:8}}><Text style={{flex:1,fontSize:13,color:appTheme().colors.textPrimary}}>{address()}</Text><CopyAddressButton address={address()} label={t("home.copyIssuer")}/></View></GroupedCard>}</If>
      </BottomSheet>
    </View>
  );
}
