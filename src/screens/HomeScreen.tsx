import { Clipboard, Image, Scroll, Text, View, computed, signal } from "nsh";
import { Button } from "nsh/base";
import { FresnicaQr } from "fresnica/native";
import { Share } from "nsh-extra";
import { t } from "../i18n";
import {
  addAssetSheetOpen,
  homeStack,
  networkSheetOpen,
  receiveSheetOpen,
  selectedAssetIdentity,
  sendPrefillAsset,
  swapPrefillAsset,
  swapSelectSourceMode,
} from "../state/navigation";
import { filterHomeAssetBalances } from "../core/homeAssetFilters";
import { formatContractBalance } from "../core/ref/contractAssets";
import { projectCreditBalanceAvailability } from "../core/ref/creditBalanceAvailability";
import { canRemoveIssuedBalance, canSendBalance } from "../core/ref/assetDetails";
import {
  accountPickerOpen,
  appTheme,
  balanceLoading,
  balanceSnapshot,
  biometricsAvailable,
  claimableBalances,
  contractTokens,
  deferPendingBackup,
  developerMode,
  discreetMode,
  estimateFiat,
  hideHomeBalances,
  favoriteAssetKeys,
  fetchClaimableBalances,
  fetchLiquidityPools,
  fetchOpenOffers,
  fiatCurrency,
  formatDisplayAmount,
  formatFiatDisplay,
  fundSelectedTestnetAccount,
  homeAssetFilters,
  isWalletBackupDeferred,
  isWalletBiometricEnrolled,
  lastCreatedMnemonic,
  liquidityPools,
  nativeBalanceBreakdown,
  network,
  openOffers,
  pendingBackupChallenge,
  prepareCancelOfferOp,
  prepareClaimBalanceOp,
  prepareLpWithdrawOp,
  refreshContractToken,
  refreshHorizon,
  removeContractToken,
  selectedWallet,
  setHideHomeBalances,
  setHomeAssetFilters,
  shortAddress,
  statusBanner,
  trackContractToken,
  submitCustomTxOp,
  submitCustomTxWithBiometrics,
  submitOfferOp,
  submitOfferWithBiometrics,
  toggleFavoriteAsset,
  updatePendingBackupAnswer,
  verifyPendingBackup,
  walletDisplayName,
  xlmQuote,
  horizonDotColor,
  networkBadgeLabel,
} from "../state/wallet";
import type { CustomTxReview, OfferReview } from "../types";
import {
  AccountAvatar,
  AppIcon,
  type AppIconName,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  GroupedCard,
  IconButton,
  ListRow,
  PrimaryTabHeader,
  ReviewDetails,
  StateView,
  TokenAvatar,
  TransactionResult,
  hapticLight,
  showReserveValue,
} from "../ui/components";
import { AddAssetSheet } from "../ui/AddAssetSheet";
import { CopyAddressButton } from "../ui/components";
import { OnboardingScreen } from "./OnboardingScreen";

type HomeCategory = "assets" | "claimable" | "pools" | "contracts";

function QuickActionCard(props: {
  icon: AppIconName;
  label: string;
  variant: "outlined" | "primary" | "outlinePrimary";
  disabled?: boolean;
  onPress: () => void;
}) {
  const c = () => appTheme().colors;
  const bg = () => {
    if (props.variant === "primary") {
      return props.disabled ? c().disabledPrimary : c().actionPrimary;
    }
    return c().surface;
  };
  const fg = () => {
    if (props.variant === "primary") {
      return props.disabled ? c().disabledPrimaryText : c().onActionPrimary;
    }
    if (props.disabled) return c().textTertiary;
    if (props.variant === "outlinePrimary") return c().actionPrimary;
    return c().textPrimary;
  };
  const borderColor = () => {
    if (props.variant === "primary") return bg();
    if (props.variant === "outlinePrimary" && !props.disabled) return c().actionPrimary;
    return c().border;
  };
  return (
    <Button
      accessibilityLabel={props.label}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        flex: 1,
        minHeight: 74,
        borderRadius: 14,
        backgroundColor: bg(),
        borderWidth: props.variant === "primary" ? 0 : 1,
        borderColor: borderColor(),
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 10,
      }}
    >
      <AppIcon name={props.icon} size={18} color={fg()} strokeWidth={2} />
      <Text style={{ fontSize: 13, lineHeight: 16, fontWeight: "600", color: fg() }}>
        {props.label}
      </Text>
    </Button>
  );
}

export function HomeScreen() {
  const category = signal<HomeCategory>("assets");
  const categorySheetOpen = signal(false);
  const filtersSheetOpen = signal(false);
  const backupSheetOpen = signal(false);
  const backupAns0 = signal("");
  const backupAns1 = signal("");
  const backupAns2 = signal("");
  const backupPositions = computed<readonly number[]>(() => {
    const v = pendingBackupChallenge()?.verification;
    return v && v.kind === "challenge" ? v.positions : [];
  });
  const backupError = signal<string | null>(null);
  const busy = signal(false);

  const pendingAction = signal<{ prepId: string; review: CustomTxReview | OfferReview } | null>(null);
  const pendingKind = signal<"claim" | "lp" | "cancelOffer">("claim");
  const actionPasscode = signal("");
  const actionHash = signal<string | null>(null);
  const lpPoolId = signal<string | null>(null);
  const lpAmount = signal("1");
  const lpMinA = signal("0");
  const lpMinB = signal("0");
  const contractInput = signal("");
  const contractError = signal<string | null>(null);
  const receiveQrUri = computed(() => {
    const addr = selectedWallet()?.address;
    if (!addr || !receiveSheetOpen()) return null;
    try {
      return FresnicaQr.generateSvgDataUri(addr, 200);
    } catch {
      return null;
    }
  });

  const isActivated = computed(() => {
    const snap = balanceSnapshot();
    return Boolean(snap && snap.exists);
  });

  const canSign = computed(() => Boolean(selectedWallet()?.protected));

  const categoryLabel = computed(() => {
    const cat = category();
    if (cat === "claimable") return t("home.claimable");
    if (cat === "pools") return t("home.pools");
    if (cat === "contracts") return t("home.contracts");
    return t("home.assets");
  });

  const nonNativeBalances = computed(() => {
    const snap = balanceSnapshot();
    if (!snap || !snap.exists) return [];
    const base = snap.assets.filter((b) => b.identity !== "XLM");
    const activeFilters = hideHomeBalances()
      ? { ...homeAssetFilters(), hideZero: false }
      : homeAssetFilters();
    return filterHomeAssetBalances(base, activeFilters, favoriteAssetKeys());
  });

  const nativeFiatText = computed(() => {
    if (hideHomeBalances()) return null;
    const snap = balanceSnapshot();
    const q = xlmQuote();
    if (!snap || !snap.exists || !q) return null;
    const est = estimateFiat(snap.xlmBalance, q.rate);
    return est ? `≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()}` : null;
  });

  const handleVerifyBackup = () => {
    backupError.set(null);
    const ch = pendingBackupChallenge();
    const count = ch?.verification.kind === "challenge" ? ch.verification.positions.length : 0;
    const allAns = [backupAns0(), backupAns1(), backupAns2()].slice(0, count);
    if (verifyPendingBackup(allAns)) {
      backupAns0.set("");
      backupAns1.set("");
      backupAns2.set("");
      backupSheetOpen.set(false);
    } else {
      backupError.set(t("home.backupWordsMismatch"));
    }
  };

  const loadCategory = async (next: HomeCategory) => {
    category.set(next);
    categorySheetOpen.set(false);
    if (!selectedWallet()) return;
    if (next === "claimable") {
      await fetchClaimableBalances().catch(() => {});
    } else if (next === "pools") {
      await fetchLiquidityPools().catch(() => {});
    }
  };

  const handleClaim = async (balanceId: string) => {
    busy.set(true);
    actionHash.set(null);
    try {
      const prep = await prepareClaimBalanceOp(balanceId);
      pendingKind.set("claim");
      pendingAction.set(prep);
    } catch (err) {
      statusBanner.set(String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareLpWithdraw = async (poolId: string) => {
    busy.set(true);
    actionHash.set(null);
    try {
      const prep = await prepareLpWithdrawOp(poolId, lpAmount(), lpMinA(), lpMinB());
      pendingKind.set("lp");
      pendingAction.set(prep);
      lpPoolId.set(null);
    } catch (err) {
      statusBanner.set(String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleCancelOffer = async (offerId: string) => {
    busy.set(true);
    actionHash.set(null);
    try {
      const prep = await prepareCancelOfferOp(offerId);
      pendingKind.set("cancelOffer");
      pendingAction.set(prep);
    } catch (err) {
      statusBanner.set(String(err));
    } finally {
      busy.set(false);
    }
  };

  const submitPrepared = async (useBio: boolean) => {
    const prep = pendingAction();
    if (!prep) return;
    busy.set(true);
    try {
      const kind = pendingKind();
      let resHash = "";
      if (kind === "cancelOffer") {
        const res = useBio
          ? await submitOfferWithBiometrics(prep.prepId, prep.review.summary)
          : await submitOfferOp(prep.prepId, actionPasscode(), prep.review.summary);
        resHash = res.hash;
        await fetchOpenOffers().catch(() => {});
      } else {
        const label = kind === "claim" ? "claimable" : "lp-withdraw";
        const res = useBio
          ? await submitCustomTxWithBiometrics(prep.prepId, label, prep.review.summary)
          : await submitCustomTxOp(prep.prepId, actionPasscode(), label, prep.review.summary);
        resHash = res.hash;
        if (kind === "claim") await fetchClaimableBalances().catch(() => {});
        if (kind === "lp") await fetchLiquidityPools().catch(() => {});
      }
      pendingAction.set(null);
      actionPasscode.set("");
      actionHash.set(resHash);
      await refreshHorizon({ force: true });
    } catch (err) {
      statusBanner.set(String(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <PrimaryTabHeader
        brand={true}
        trailing={
          <Button
            accessibilityLabel={networkBadgeLabel()}
            onPress={() => {
              hapticLight();
              networkSheetOpen.set(true);
            }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 6,
              borderRadius: 999,
            }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: horizonDotColor(),
              }}
            />
            <Text
              style={{
                fontSize: 14,
                fontWeight: "600",
                color: appTheme().colors.textPrimary,
              }}
            >
              {networkBadgeLabel()}
            </Text>
            <AppIcon
              name="chevronDown"
              size={14}
              color={appTheme().colors.textSecondary}
              strokeWidth={2}
            />
          </Button>
        }
      />

      <Scroll
        style={{ flex: 1 }}
        refreshing={balanceLoading()}
        onRefresh={() => void refreshHorizon({ force: true })}
      >
        <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 28, gap: 18 }}>
          <If
            when={selectedWallet()}
            else={<OnboardingScreen embedded={true} />}
          >
            {(wallet) => (
              <View style={{ gap: 18 }}>
                {/* Account row directly on canvas (no card box) */}
                <Button
                  accessibilityLabel={t("common.switch")}
                  onPress={() => {
                    hapticLight();
                    accountPickerOpen.set(true);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    paddingVertical: 2,
                  }}
                >
                  <AccountAvatar address={wallet().address} size={44} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <Text
                        style={{
                          fontSize: 17,
                          lineHeight: 22,
                          fontWeight: "700",
                          color: appTheme().colors.textPrimary,
                        }}
                      >
                        {walletDisplayName(wallet())}
                      </Text>
                      <If when={!wallet().protected}>
                        <Text
                          style={{
                            fontSize: 13,
                            lineHeight: 18,
                            color: appTheme().colors.textSecondary,
                          }}
                        >
                          {t("common.readOnly")}
                        </Text>
                      </If>
                    </View>
                    <Text
                      style={{
                        fontSize: 13,
                        lineHeight: 18,
                        color: appTheme().colors.textSecondary,
                      }}
                    >
                      {discreetMode() ? "••••••" : shortAddress(wallet().address)}
                    </Text>
                  </View>
                  <AppIcon
                    name="chevronDown"
                    size={18}
                    color={appTheme().colors.textPrimary}
                    strokeWidth={1.9}
                  />
                </Button>

                {/* Deferred backup reminder */}
                <If when={!pendingBackupChallenge() && isWalletBackupDeferred(wallet().name)}>
                  <View
                    style={{
                      backgroundColor: appTheme().colors.warningMuted,
                      borderRadius: 14,
                      padding: 14,
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <AppIcon name="circleAlert" size={18} color={appTheme().colors.warning} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                          {t("home.backupPendingTitle")}
                        </Text>
                        <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                          {t("home.backupPendingDesc")}
                        </Text>
                      </View>
                    </View>
                    <FresnicaButton
                      label={t("home.openAccountDetails")}
                      variant="secondary"
                      compact={true}
                      onPress={() => homeStack.push("account-details")}
                    />
                  </View>
                </If>

                {/* Pending backup prompt */}
                <If when={pendingBackupChallenge()?.walletName === wallet().name}>
                  <View
                    style={{
                      backgroundColor: appTheme().colors.warningMuted,
                      borderRadius: 14,
                      padding: 14,
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <AppIcon name="circleAlert" size={18} color={appTheme().colors.warning} />
                      <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                        {t("home.pendingBackup")}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <FresnicaButton
                        label={t("home.backupNow")}
                        compact={true}
                        onPress={() => backupSheetOpen.set(true)}
                      />
                      <FresnicaButton
                        label={t("home.backupLater")}
                        variant="secondary"
                        compact={true}
                        onPress={() => void deferPendingBackup()}
                      />
                    </View>
                  </View>
                </If>

                {/* 3 Large Action Cards: Send · Swap · Receive */}
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <QuickActionCard
                    icon="arrowUpRight"
                    label={t("home.send")}
                    variant="outlined"
                    disabled={!canSign() || !isActivated()}
                    onPress={() => homeStack.push("send-form")}
                  />
                  <QuickActionCard
                    icon="arrowLeftRight"
                    label={t("home.swap")}
                    variant="primary"
                    disabled={!canSign() || !isActivated()}
                    onPress={() => {
                      swapSelectSourceMode.set(false);
                      homeStack.push("swap");
                    }}
                  />
                  <QuickActionCard
                    icon="arrowDownLeft"
                    label={t("home.receive")}
                    variant="outlinePrimary"
                    onPress={() => receiveSheetOpen.set(true)}
                  />
                </View>

                {/* Section Header: Assets ⌄ [clock N]   [+ Add] [filter] */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingTop: 4,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Button
                      accessibilityLabel={categoryLabel()}
                      onPress={() => {
                        hapticLight();
                        categorySheetOpen.set(true);
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingVertical: 6,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 18,
                          lineHeight: 22,
                          fontWeight: "700",
                          color: appTheme().colors.textPrimary,
                        }}
                      >
                        {categoryLabel()}
                      </Text>
                      <AppIcon
                        name="chevronDown"
                        size={17}
                        color={appTheme().colors.textPrimary}
                        strokeWidth={2}
                      />
                    </Button>
                    <If when={category() === "assets" && claimableBalances().length > 0}>
                      <Button
                        accessibilityLabel={`${t("home.claimable")} ${claimableBalances().length}`}
                        onPress={() => void loadCategory("claimable")}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: 999,
                          backgroundColor: appTheme().colors.actionPrimarySubtle,
                        }}
                      >
                        <AppIcon name="clock" size={13} color={appTheme().colors.actionPrimary} />
                        <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.actionPrimary }}>
                          {String(claimableBalances().length)}
                        </Text>
                      </Button>
                    </If>
                  </View>

                  <If when={category() === "assets"}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <If when={canSign() && isActivated()}>
                        <Button
                          accessibilityLabel={t("home.addAsset")}
                          onPress={() => {
                            hapticLight();
                            addAssetSheetOpen.set(true);
                          }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                            borderRadius: 8,
                          }}
                        >
                          <AppIcon name="plus" size={17} color={appTheme().colors.actionPrimary} />
                          <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.actionPrimary }}>
                            {t("home.assetsAdd")}
                          </Text>
                        </Button>
                      </If>
                      <IconButton
                        icon="listFilter"
                        size={19}
                        color={
                          homeAssetFilters().starredOnly || (!hideHomeBalances() && homeAssetFilters().hideZero)
                            ? appTheme().colors.actionPrimary
                            : appTheme().colors.textSecondary
                        }
                        accessibilityLabel={t("home.assetOptionsTitle")}
                        onPress={() => filtersSheetOpen.set(true)}
                      />
                    </View>
                  </If>
                </View>

                {/* Syncing account card (avoid flashing "not activated" while loading) */}
                <If when={category() === "assets" && !isActivated() && balanceLoading()}>
                  <View
                    style={{
                      backgroundColor: appTheme().colors.surface,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: appTheme().colors.separatorSubtle,
                      paddingHorizontal: 20,
                      paddingVertical: 22,
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontSize: 15, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                      {t("home.syncingAccount")}
                    </Text>
                  </View>
                </If>

                {/* Unactivated account card */}
                <If when={category() === "assets" && !isActivated() && !balanceLoading()}>
                  <View
                    style={{
                      backgroundColor: appTheme().colors.actionPrimarySubtle,
                      borderRadius: 16,
                      paddingHorizontal: 20,
                      paddingVertical: 22,
                      gap: 14,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 19,
                        lineHeight: 24,
                        fontWeight: "700",
                        color: appTheme().colors.textPrimary,
                        textAlign: "center",
                      }}
                    >
                      {t("home.notActivatedTitle")}
                    </Text>
                    <Text
                      style={{
                        fontSize: 14,
                        lineHeight: 20,
                        color: appTheme().colors.textSecondary,
                      }}
                    >
                      {t("home.notActivatedDesc")}
                    </Text>
                    <Text
                      style={{
                        fontSize: 12,
                        lineHeight: 17,
                        color: appTheme().colors.textPrimary,
                        textAlign: "center",
                      }}
                    >
                      {wallet().address}
                    </Text>
                    <FresnicaButton
                      label={t("home.refreshAccount")}
                      variant="surface"
                      onPress={() => void refreshHorizon()}
                    />
                    <If when={network() === "testnet"}>
                      <FresnicaButton
                        label={t("home.friendbot")}
                        variant="primary"
                        onPress={() => void fundSelectedTestnetAccount()}
                      />
                    </If>
                  </View>
                </If>

                {/* Funded Assets List */}
                <If when={category() === "assets" && isActivated()}>
                  <GroupedCard>
                    <ListRow
                      leading={<TokenAvatar identity="XLM" size={40} />}
                      title="XLM"
                      subtitle={
                        showReserveValue() && balanceSnapshot()
                          ? `${t("home.xlmName")} · ${t("home.reserve")}: ${((2 + balanceSnapshot()!.subentryCount) * 0.5).toFixed(1)} XLM`
                          : t("home.xlmName")
                      }
                      last={nonNativeBalances().length === 0}
                      trailing={
                        <View style={{ alignItems: "flex-end", gap: 2 }}>
                          <Text
                            style={{
                              fontSize: 15,
                              lineHeight: 20,
                              fontWeight: "700",
                              color: appTheme().colors.textPrimary,
                            }}
                          >
                            {hideHomeBalances()
                              ? "••••"
                              : formatDisplayAmount(balanceSnapshot()?.xlmBalance ?? "0")}
                          </Text>
                          <If when={nativeFiatText()}>
                            {(fiat) => (
                              <Text
                                style={{
                                  fontSize: 12,
                                  lineHeight: 16,
                                  color: appTheme().colors.textSecondary,
                                }}
                              >
                                {fiat()}
                              </Text>
                            )}
                          </If>
                        </View>
                      }
                      onPress={() => selectedAssetIdentity.set("XLM")}
                    />
                    <Each of={nonNativeBalances()} key={(b) => b.identity}>
                      {(asset) => (
                        <ListRow
                          leading={<TokenAvatar identity={asset().identity} size={40} />}
                          title={asset().identity.split(":")[0] ?? asset().identity}
                          subtitle={asset().identity.includes(":") ? shortAddress(asset().identity.split(":")[1] ?? "") : asset().identity}
                          trailing={
                            <Text
                              style={{
                                fontSize: 15,
                                fontWeight: "600",
                                color: appTheme().colors.textPrimary,
                              }}
                            >
                              {hideHomeBalances() ? "••••" : formatDisplayAmount(asset().balance)}
                            </Text>
                          }
                          onPress={() => selectedAssetIdentity.set(asset().identity)}
                        />
                      )}
                    </Each>
                  </GroupedCard>
                </If>

                {/* Dedicated Soroban Contract Assets Panel (ref-mobile ContractAssetsPanel) */}
                <If when={category() === "contracts"}>
                  <View style={{ gap: 12 }}>
                    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                      <View style={{ flex: 1 }}>
                        <FieldInput
                          label={t("assets.contractId")}
                          placeholder="C..."
                          value={contractInput()}
                          onChange={(v) => contractInput.set(v)}
                        />
                      </View>
                      <FresnicaButton
                        label={t("home.assetsAdd")}
                        compact={true}
                        disabled={busy() || !contractInput().trim()}
                        onPress={() => {
                          contractError.set(null);
                          busy.set(true);
                          void trackContractToken(contractInput().trim())
                            .then(() => contractInput.set(""))
                            .catch((err) => contractError.set(err instanceof Error ? err.message : String(err)))
                            .finally(() => busy.set(false));
                        }}
                      />
                    </View>
                    <If when={contractError()}>
                      {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
                    </If>
                    <If
                      when={contractTokens().length > 0}
                      else={
                        <StateView
                          icon="layers"
                          title={t("home.contracts")}
                          message={t("assets.contractEmptyDesc")}
                        />
                      }
                    >
                      <GroupedCard>
                        <Each of={contractTokens()} key={(tok) => tok.contractId}>
                          {(tok, idx) => {
                            const balObj = tok().balance;
                            const formatted = balObj
                              ? formatContractBalance(balObj.baseUnits, tok().metadata.decimals)
                              : undefined;
                            const display = hideHomeBalances()
                              ? "••••"
                              : formatted
                                ? formatDisplayAmount(formatted)
                                : t("assets.balanceUnavailable");
                            return (
                              <ListRow
                                leading={<TokenAvatar identity={`${tok().metadata.symbol}:${tok().contractId}`} size={40} />}
                                title={tok().metadata.symbol}
                                subtitle={`${tok().metadata.name} · ${shortAddress(tok().contractId)}`}
                                last={idx() === contractTokens().length - 1}
                                trailing={
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                    <Text style={{ fontSize: 15, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                                      {display}
                                    </Text>
                                    <IconButton
                                      icon="refreshCw"
                                      size={15}
                                      color={appTheme().colors.textSecondary}
                                      accessibilityLabel={t("common.refresh")}
                                      onPress={() => void refreshContractToken(tok().contractId)}
                                    />
                                    <IconButton
                                      icon="trash2"
                                      size={15}
                                      color={appTheme().colors.negative}
                                      accessibilityLabel={t("common.remove")}
                                      onPress={() => void removeContractToken(tok().contractId)}
                                    />
                                  </View>
                                }
                              />
                            );
                          }}
                        </Each>
                      </GroupedCard>
                    </If>
                  </View>
                </If>

                <If when={false}>
                  <View style={{ gap: 8 }}>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: "600",
                        color: appTheme().colors.textSecondary,
                        paddingHorizontal: 4,
                      }}
                    >
                      {t("assets.contractTokens")}
                    </Text>
                    <GroupedCard>
                      <Each of={contractTokens()} key={(tok) => tok.contractId}>
                        {(tok, idx) => {
                          const balObj = tok().balance;
                          const formatted = balObj
                            ? formatContractBalance(balObj.baseUnits, tok().metadata.decimals)
                            : undefined;
                          const display = hideHomeBalances()
                            ? "••••"
                            : formatted
                              ? formatDisplayAmount(formatted)
                              : t("assets.balanceUnavailable");
                          return (
                            <ListRow
                              leading={<TokenAvatar identity={`${tok().metadata.symbol}:${tok().contractId}`} size={40} />}
                              title={tok().metadata.symbol}
                              subtitle={`${tok().metadata.name} · ${shortAddress(tok().contractId)}`}
                              last={idx() === contractTokens().length - 1}
                              trailing={
                                <Text
                                  style={{
                                    fontSize: 15,
                                    fontWeight: "600",
                                    color: appTheme().colors.textPrimary,
                                  }}
                                >
                                  {display}
                                </Text>
                              }
                            />
                          );
                        }}
                      </Each>
                    </GroupedCard>
                  </View>
                </If>

                {/* Claimable balances */}
                <If when={category() === "claimable"}>
                  <View style={{ gap: 10 }}>
                    <If
                      when={claimableBalances().length > 0}
                      else={
                        <StateView
                          icon="clock"
                          title={t("home.noClaimable")}
                          message={t("home.noClaimableDesc")}
                        />
                      }
                    >
                      <GroupedCard>
                        <Each of={claimableBalances()} key={(c) => c.id}>
                          {(c) => (
                            <ListRow
                              title={`${c().amount} ${c().asset}`}
                              subtitle={
                                c().asset.includes(":")
                                  ? `Issuer: ${shortAddress(c().asset.split(":")[1] ?? "")}`
                                  : `Sponsor: ${shortAddress(c().sponsor ?? "")}`
                              }
                              trailing={
                                <FresnicaButton
                                  label={t("home.claim")}
                                  compact={true}
                                  disabled={!canSign() || busy()}
                                  onPress={() => void handleClaim(c().id)}
                                />
                              }
                            />
                          )}
                        </Each>
                      </GroupedCard>
                    </If>
                    <FresnicaButton
                      label={t("common.refresh")}
                      variant="secondary"
                      icon="refreshCw"
                      onPress={() => void fetchClaimableBalances()}
                    />
                  </View>
                </If>

                {/* Liquidity pools */}
                <If when={category() === "pools"}>
                  <View style={{ gap: 10 }}>
                    <If
                      when={liquidityPools().length > 0}
                      else={
                        <StateView
                          icon="layers"
                          title={t("home.noPools")}
                          message={t("home.noPoolsDesc")}
                        />
                      }
                    >
                      <GroupedCard>
                        <Each of={liquidityPools()} key={(p) => p.poolId}>
                          {(p) => (
                            <ListRow
                              title={p().reserves.map((r) => r.asset.split(":")[0]).join(" / ")}
                              subtitle={`Shares ${p().shares} · ${p().poolId.slice(0, 10)}...`}
                              trailing={
                                <FresnicaButton
                                  label={t("home.withdraw")}
                                  variant="secondary"
                                  compact={true}
                                  disabled={!canSign() || busy()}
                                  onPress={() => lpPoolId.set(p().poolId)}
                                />
                              }
                            />
                          )}
                        </Each>
                      </GroupedCard>
                    </If>
                    <FresnicaButton
                      label={t("common.refresh")}
                      variant="secondary"
                      icon="refreshCw"
                      onPress={() => void fetchLiquidityPools()}
                    />
                  </View>
                </If>

                {/* Open offers (kept unreachable; Orders row routes to MarketsScreen) */}
                <If when={false}>
                  <View style={{ gap: 10 }}>
                    <If
                      when={openOffers().length > 0}
                      else={
                        <StateView
                          icon="arrowLeftRight"
                          title={t("home.noOffers")}
                          message={t("home.noOffersDesc")}
                        />
                      }
                    >
                      <GroupedCard>
                        <Each of={openOffers()} key={(o) => o.offerId}>
                          {(o) => (
                            <ListRow
                              title={`${o().amount} ${o().selling} → ${o().buying}`}
                              subtitle={`Price ${o().price}`}
                              trailing={
                                <FresnicaButton
                                  label={t("common.cancel")}
                                  variant="secondary"
                                  compact={true}
                                  disabled={!canSign() || busy()}
                                  onPress={() => void handleCancelOffer(o().offerId)}
                                />
                              }
                            />
                          )}
                        </Each>
                      </GroupedCard>
                    </If>
                    <FresnicaButton
                      label={t("common.refresh")}
                      variant="secondary"
                      icon="refreshCw"
                      onPress={() => void fetchOpenOffers()}
                    />
                  </View>
                </If>

                <If when={actionHash()}>
                  {(h) => (
                    <TransactionResult
                      title={t("common.txSubmitted")}
                      hash={h()}
                      onDone={() => actionHash.set(null)}
                    />
                  )}
                </If>
              </View>
            )}
          </If>
        </View>
      </Scroll>

      {/* Category Picker Sheet (1:1 with ref-mobile AssetCategoryDialog) */}
      <BottomSheet
        open={categorySheetOpen()}
        title={t("home.categoryTitle")}
        onClose={() => categorySheetOpen.set(false)}
      >
        <GroupedCard>
          <ListRow
            title={t("home.assets")}
            selected={category() === "assets"}
            trailing={
              <If when={category() === "assets"}>
                <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
              </If>
            }
            onPress={() => void loadCategory("assets")}
          />
          <If when={developerMode() || claimableBalances().length > 0}>
            <ListRow
              title={t("home.claimable")}
              selected={category() === "claimable"}
              trailing={
                <If when={category() === "claimable"}>
                  <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
                </If>
              }
              onPress={() => void loadCategory("claimable")}
            />
          </If>
          <ListRow
            title={t("home.pools")}
            selected={category() === "pools"}
            trailing={
              <If when={category() === "pools"}>
                <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
              </If>
            }
            onPress={() => void loadCategory("pools")}
          />
          <ListRow
            title={t("home.contracts")}
            selected={category() === "contracts"}
            trailing={
              <If when={category() === "contracts"}>
                <AppIcon name="check" size={18} color={appTheme().colors.actionPrimary} />
              </If>
            }
            onPress={() => void loadCategory("contracts")}
          />
          <ListRow
            title={t("home.orders")}
            navigation={true}
            last={true}
            onPress={() => {
              categorySheetOpen.set(false);
              homeStack.push("markets");
            }}
          />
        </GroupedCard>
      </BottomSheet>

      {/* Receive Sheet (1:1 with ref-mobile ReceiveSheet) */}
      <BottomSheet
        open={receiveSheetOpen()}
        title={t("home.receive")}
        onClose={() => receiveSheetOpen.set(false)}
      >
        <If when={selectedWallet()}>
          {(w) => (
            <View style={{ gap: 14, alignItems: "center" }}>
              <View style={{ alignItems: "center", gap: 4 }}>
                <Text style={{ fontSize: 17, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                  {walletDisplayName(w())}
                </Text>
                <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                  {network() === "mainnet" ? t("network.mainnetFull") : t("network.testnetFull")}
                </Text>
              </View>
              <If when={receiveQrUri()}>
                {(uri) => (
                  <View
                    style={{
                      padding: 16,
                      borderRadius: 16,
                      backgroundColor: "#FFFFFF",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Image src={uri()} style={{ width: 200, height: 200 }} />
                  </View>
                )}
              </If>
              <View
                style={{
                  width: "100%",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 12,
                  backgroundColor: appTheme().colors.surfaceMuted,
                }}
              >
                <Text
                  style={{
                    flex: 1,
                    fontSize: 12,
                    lineHeight: 17,
                    color: appTheme().colors.textPrimary,
                  }}
                >
                  {w().address}
                </Text>
                <CopyAddressButton address={w().address} />
              </View>
              <View style={{ width: "100%", gap: 8 }}>
                <FresnicaButton
                  label={t("receive.createRequestLink")}
                  onPress={() => {
                    receiveSheetOpen.set(false);
                    homeStack.push("request");
                  }}
                />
                <FresnicaButton
                  label={t("receive.shareAddress")}
                  variant="secondary"
                  icon="share2"
                  onPress={() => {
                    void Share.show({ title: t("home.receive"), text: w().address }).catch(() => {
                      void Clipboard.writeText(w().address);
                      statusBanner.set(t("common.copied"));
                    });
                  }}
                />
              </View>
            </View>
          )}
        </If>
      </BottomSheet>

      <AddAssetSheet />

      {/* Backup Verification Sheet */}
      <BottomSheet
        open={backupSheetOpen()}
        title={t("home.backupNow")}
        onClose={() => backupSheetOpen.set(false)}
      >
        <If when={pendingBackupChallenge()}>
          {(pb) => (
            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                {t("home.backupVerifyDesc")}
              </Text>
              <If when={lastCreatedMnemonic()?.phrase}>
                {(phrase) => (
                  <View
                    style={{
                      padding: 12,
                      borderRadius: 12,
                      backgroundColor: appTheme().colors.surfaceMuted,
                    }}
                  >
                    <Text style={{ fontSize: 13, lineHeight: 20, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                      {phrase()}
                    </Text>
                  </View>
                )}
              </If>
              <If when={backupPositions().length > 0}>
                <View style={{ gap: 10 }}>
                  <If when={backupPositions().length >= 1}>
                    <FieldInput
                      label={`Word #${(backupPositions()[0] ?? 0) + 1}`}
                      placeholder={t("home.enterWord")}
                      value={backupAns0()}
                      onChange={(v) => {
                        backupAns0.set(v);
                        updatePendingBackupAnswer(0, v.trim().length > 0);
                      }}
                    />
                  </If>
                  <If when={backupPositions().length >= 2}>
                    <FieldInput
                      label={`Word #${(backupPositions()[1] ?? 1) + 1}`}
                      placeholder={t("home.enterWord")}
                      value={backupAns1()}
                      onChange={(v) => {
                        backupAns1.set(v);
                        updatePendingBackupAnswer(1, v.trim().length > 0);
                      }}
                    />
                  </If>
                  <If when={backupPositions().length >= 3}>
                    <FieldInput
                      label={`Word #${(backupPositions()[2] ?? 2) + 1}`}
                      placeholder={t("home.enterWord")}
                      value={backupAns2()}
                      onChange={(v) => {
                        backupAns2.set(v);
                        updatePendingBackupAnswer(2, v.trim().length > 0);
                      }}
                    />
                  </If>
                </View>
              </If>
              <If when={backupError()}>
                {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
              </If>
              <FresnicaButton label={t("home.confirmBackup")} onPress={handleVerifyBackup} />
            </View>
          )}
        </If>
      </BottomSheet>

      {/* LP Withdraw Sheet */}
      <BottomSheet
        open={lpPoolId() !== null}
        title={t("home.withdrawLpTitle")}
        onClose={() => lpPoolId.set(null)}
      >
        <If when={lpPoolId()}>
          {(pid) => (
            <View style={{ gap: 10 }}>
              <FieldInput label={t("home.sharesToWithdraw")} placeholder="1" value={lpAmount()} onChange={(v) => lpAmount.set(v)} />
              <FieldInput label={t("home.minAmountA")} placeholder="0" value={lpMinA()} onChange={(v) => lpMinA.set(v)} />
              <FieldInput label={t("home.minAmountB")} placeholder="0" value={lpMinB()} onChange={(v) => lpMinB.set(v)} />
              <FresnicaButton
                label={t("home.reviewWithdrawal")}
                disabled={busy()}
                onPress={() => void handlePrepareLpWithdraw(pid())}
              />
            </View>
          )}
        </If>
      </BottomSheet>

      {/* Asset Details Sheet */}
      <BottomSheet
        open={selectedAssetIdentity() !== null}
        title={selectedAssetIdentity() ? (selectedAssetIdentity()!.split(":")[0] ?? t("home.assetFallback")) : t("home.assetFallback")}
        onClose={() => selectedAssetIdentity.set(null)}
      >
        <If when={selectedAssetIdentity()}>
          {(id) => {
            const isNative = id() === "XLM";
            const code = id().split(":")[0] ?? id();
            const issuer = id().includes(":") ? (id().split(":")[1] ?? "") : "";
            const snap = balanceSnapshot();
            const bal = isNative
              ? (snap?.xlmBalance ?? "0")
              : (snap?.assets.find((a) => a.identity === id())?.balance ?? "0");
            const bd = isNative ? nativeBalanceBreakdown() : null;
            const creditLine = !isNative && issuer
              ? (snap?.balanceLines ?? []).find((l) => l.asset.kind === "credit" && l.asset.code === code && l.asset.issuer === issuer)
              : undefined;
            const creditAvail = creditLine ? projectCreditBalanceAvailability(creditLine) : null;
            const sendAllowed = creditLine ? canSendBalance(creditLine) : true;
            const removeAllowed = creditLine ? canRemoveIssuedBalance(creditLine) : true;
            const isStarred = !isNative && favoriteAssetKeys().includes(id());
            const reserveRows = bd
              ? [
                  { label: t("asset.totalBalance"), value: hideHomeBalances() ? "••••" : `${formatDisplayAmount(bd.total)} XLM` },
                  { label: t("asset.baseReserve"), value: `${formatDisplayAmount(bd.accountMinimum)} XLM` },
                  { label: `${t("asset.subentryReserve")} (${bd.subentryCount + bd.numSponsoring} × 0.5)`, value: `${formatDisplayAmount(bd.grossEntryReserve)} XLM` },
                  ...(bd.numSponsored > 0
                    ? [{ label: `${t("asset.sponsorshipOffset")} (${bd.numSponsored} × 0.5)`, value: `-${formatDisplayAmount(bd.sponsorshipOffset)} XLM` }]
                    : []),
                  ...(bd.sellingLiabilities !== "0.0000000"
                    ? [{ label: t("asset.sellingLiabilities"), value: `${formatDisplayAmount(bd.sellingLiabilities)} XLM` }]
                    : []),
                  { label: t("asset.availableToSpend"), value: hideHomeBalances() ? "••••" : `${formatDisplayAmount(bd.available)} XLM` },
                ]
              : [];
            return (
              <View style={{ gap: 14 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                  <TokenAvatar identity={id()} size={48} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 18, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                      {isNative ? "XLM · Stellar Lumens" : code}
                    </Text>
                    <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
                      {hideHomeBalances() ? "••••" : `${formatDisplayAmount(bal)} ${code}`}
                    </Text>
                  </View>
                  <If when={!isNative}>
                    <IconButton
                      icon="star"
                      size={20}
                      color={isStarred ? appTheme().colors.warning : appTheme().colors.textTertiary}
                      accessibilityLabel={isStarred ? t("asset.unstar") : t("asset.star")}
                      onPress={() => void toggleFavoriteAsset(id())}
                    />
                  </If>
                </View>

                <If when={isNative && bd}>
                  <ReviewDetails
                    title={t("asset.reserveBreakdown")}
                    rows={reserveRows}
                  />
                </If>

                <If when={!isNative && issuer}>
                  <View style={{ gap: 10 }}>
                    <If when={creditAvail}>
                      <ReviewDetails
                        title={t("home.assetStatus")}
                        rows={[
                          {
                            label: t("asset.availableToSpend"),
                            value: hideHomeBalances()
                              ? "••••"
                              : creditAvail?.available
                                ? `${formatDisplayAmount(creditAvail.available)} ${code}`
                                : "—",
                          },
                          {
                            label: t("home.authorization"),
                            value: creditAvail?.authorization ?? "unknown",
                          },
                          ...(creditLine && creditLine.asset.kind === "credit" && creditLine.limit
                            ? [{ label: t("home.trustlineLimit"), value: formatDisplayAmount(creditLine.limit) }]
                            : []),
                          ...(creditLine && creditLine.asset.kind === "credit" && creditLine.isClawbackEnabled
                            ? [{ label: t("home.clawback"), value: t("common.enabled") }]
                            : []),
                          {
                            label: t("home.removable"),
                            value: removeAllowed ? t("common.yes") : t("home.removableNo"),
                          },
                        ]}
                      />
                    </If>
                    <GroupedCard>
                    <ListRow
                      title={t("home.issuer")}
                      subtitle={shortAddress(issuer)}
                      last={true}
                      trailing={
                        <IconButton
                          icon="copy"
                          size={16}
                          accessibilityLabel={t("home.copyIssuer")}
                          onPress={() => {
                            void Clipboard.writeText(issuer);
                            statusBanner.set(t("home.copiedIssuer"));
                          }}
                        />
                      }
                    />
                    </GroupedCard>
                  </View>
                </If>

                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("home.send")}
                      icon="arrowUpRight"
                      disabled={!sendAllowed}
                      onPress={() => {
                        const target = id();
                        selectedAssetIdentity.set(null);
                        sendPrefillAsset.set(target);
                        homeStack.push("send-form");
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
                        homeStack.push("request");
                      }}
                    />
                  </View>
                </View>

                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <FresnicaButton
                      label={t("home.swap")}
                      variant="secondary"
                      icon="arrowLeftRight"
                      onPress={() => {
                        const target = id();
                        selectedAssetIdentity.set(null);
                        swapPrefillAsset.set(target);
                        homeStack.push("swap");
                      }}
                    />
                  </View>
                  <If when={!isNative}>
                    <View style={{ flex: 1 }}>
                      <FresnicaButton
                        label={t("asset.manageTrustline")}
                        variant="secondary"
                        icon="layers"
                        onPress={() => {
                          selectedAssetIdentity.set(null);
                          homeStack.push("manage-assets");
                        }}
                      />
                    </View>
                  </If>
                </View>
              </View>
            );
          }}
        </If>
      </BottomSheet>

      {/* Home Asset Options Sheet (1:1 with ref-mobile HomeAssetFiltersSheet) */}
      <BottomSheet
        open={filtersSheetOpen()}
        title={t("home.assetOptionsTitle")}
        onClose={() => filtersSheetOpen.set(false)}
      >
        <GroupedCard>
          <ListRow
            leading={<AppIcon name={hideHomeBalances() ? "eyeOff" : "eye"} size={18} color={hideHomeBalances() ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary} />}
            title={t("home.hideBalances")}
            value={hideHomeBalances() ? t("home.filterOn") : t("home.filterOff")}
            onPress={() => void setHideHomeBalances(!hideHomeBalances())}
          />
          <ListRow
            leading={<AppIcon name="star" size={18} color={homeAssetFilters().starredOnly ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary} />}
            title={t("home.starredOnly")}
            value={homeAssetFilters().starredOnly ? t("home.filterOn") : t("home.filterOff")}
            onPress={() => void setHomeAssetFilters({ starredOnly: !homeAssetFilters().starredOnly })}
          />
          <ListRow
            leading={<AppIcon name="wallet" size={18} color={!hideHomeBalances() && homeAssetFilters().hideZero ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary} />}
            title={t("home.hideZero")}
            value={!hideHomeBalances() && homeAssetFilters().hideZero ? t("home.filterOn") : t("home.filterOff")}
            onPress={() => {
              if (!hideHomeBalances()) void setHomeAssetFilters({ hideZero: !homeAssetFilters().hideZero });
            }}
          />
          <ListRow
            leading={<AppIcon name="plus" size={18} color={appTheme().colors.actionPrimary} />}
            title={t("home.addAsset")}
            navigation={true}
            last={true}
            onPress={() => {
              filtersSheetOpen.set(false);
              addAssetSheetOpen.set(true);
            }}
          />
        </GroupedCard>
      </BottomSheet>

      {/* Prepared Action Review Sheet */}
      <BottomSheet
        open={pendingAction() !== null}
        title={t("common.reviewTx")}
        onClose={() => pendingAction.set(null)}
      >
        <If when={pendingAction()}>
          {(prep) => (
            <View style={{ gap: 12 }}>
              <ReviewDetails
                title={t("common.summary")}
                rows={[
                  { label: t("common.operation"), value: prep().review.operation },
                  { label: t("common.feeXlm"), value: prep().review.feeXlm },
                  { label: t("account.network"), value: prep().review.network },
                ]}
              />
              <FieldInput
                label={t("common.signingPasscode")}
                placeholder={t("common.enterWalletPasscode")}
                value={actionPasscode()}
                masked={true}
                onChange={(v) => actionPasscode.set(v)}
              />
              <FresnicaButton
                label={t("common.signSubmit")}
                disabled={busy()}
                onPress={() => void submitPrepared(false)}
              />
              <If when={biometricsAvailable() && isWalletBiometricEnrolled()}>
                <FresnicaButton
                  label={t("common.signBiometrics")}
                  variant="secondary"
                  icon="fingerprint"
                  disabled={busy()}
                  onPress={() => void submitPrepared(true)}
                />
              </If>
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
