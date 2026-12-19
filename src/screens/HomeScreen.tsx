import { Clipboard, Text, View, signal } from "nsh";
import { t } from "../i18n";
import {
  globalScannerOpen,
  homeStack,
  openSettingsRoute,
} from "../state/navigation";
import {
  accountPickerOpen,
  appTheme,
  balanceSnapshot,
  canUseBiometricTxSigning,
  claimableBalances,
  deferPendingBackup,
  discreetMode,
  estimateFiat,
  fetchClaimableBalances,
  fetchLiquidityPools,
  fetchOpenOffers,
  fiatCurrency,
  formatFiatDisplay,
  freshXlmQuote,
  fundSelectedTestnetAccount,
  isWalletBackupDeferred,
  lastCreatedMnemonic,
  liquidityPools,
  mainnetWriteEnabled,
  network,
  openOffers,
  pendingBackupChallenge,
  prepareCancelOfferOp,
  prepareClaimBalanceOp,
  prepareLpWithdrawOp,
  refreshHorizon,
  selectedWallet,
  setDiscreet,
  shortAddress,
  statusBanner,
  submitCustomTxOp,
  submitCustomTxWithBiometrics,
  submitOfferOp,
  submitOfferWithBiometrics,
  verifyPendingBackup,
} from "../state/wallet";
import type { CustomTxReview, OfferReview, SubmitResult } from "../types";
import {
  AccountAvatar,
  ActionTile,
  AppBrandMark,
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SelectableChip,
  StateView,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";
import { OnboardingScreen } from "./OnboardingScreen";

type HomeCategory = "tokens" | "claimable" | "pools" | "offers";

export function HomeScreen() {
  const category = signal<HomeCategory>("tokens");

  // Proof-of-Backup challenge
  const backupWordA = signal("");
  const backupWordB = signal("");
  const backupErr = signal<string | null>(null);

  // Claimable / LP / Offer actions
  const catBusy = signal(false);
  const catStatus = signal<string | null>(null);
  const homeTxResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);
  const customPrep = signal<{ kind: string; prepId: string; review: CustomTxReview } | null>(null);
  const cancelPrep = signal<{ offerId: string; prepId: string; review: OfferReview } | null>(null);
  const lpPoolId = signal("");
  const lpAmount = signal("");
  const lpMinA = signal("0");
  const lpMinB = signal("0");
  const actionPasscode = signal("");

  const handleVerifyBackup = () => {
    if (verifyPendingBackup(backupWordA(), backupWordB())) {
      backupWordA.set("");
      backupWordB.set("");
      backupErr.set(null);
    } else {
      backupErr.set("Words do not match the generated phrase");
    }
  };

  const handleLoadClaimable = async () => {
    catStatus.set(null);
    catBusy.set(true);
    try {
      await fetchClaimableBalances();
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handlePrepareClaim = async (balanceId: string) => {
    catStatus.set(null);
    homeTxResult.set(null);
    catBusy.set(true);
    try {
      const prep = await prepareClaimBalanceOp(balanceId);
      customPrep.set({ kind: "claim_balance", prepId: prep.prepId, review: prep.review });
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handleLoadPools = async () => {
    catStatus.set(null);
    catBusy.set(true);
    try {
      await fetchLiquidityPools();
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handlePrepareLpWithdraw = async (poolId: string) => {
    catStatus.set(null);
    homeTxResult.set(null);
    catBusy.set(true);
    try {
      const prep = await prepareLpWithdrawOp(poolId, lpAmount(), lpMinA(), lpMinB());
      customPrep.set({ kind: "lp_withdraw", prepId: prep.prepId, review: prep.review });
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handleSubmitCustom = async () => {
    const prep = customPrep();
    if (!prep) return;
    catStatus.set(null);
    catBusy.set(true);
    try {
      const res = await submitCustomTxOp(prep.prepId, actionPasscode(), prep.kind, prep.review.summary);
      actionPasscode.set("");
      customPrep.set(null);
      homeTxResult.set({ title: "Transaction submitted", summary: prep.review.summary, res });
    } catch (err) {
      actionPasscode.set("");
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handleSubmitCustomBio = async () => {
    const prep = customPrep();
    if (!prep) return;
    catStatus.set(null);
    catBusy.set(true);
    try {
      const res = await submitCustomTxWithBiometrics(prep.prepId, prep.kind, prep.review.summary);
      customPrep.set(null);
      homeTxResult.set({ title: "Transaction submitted", summary: prep.review.summary, res });
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handleLoadOffers = async () => {
    catStatus.set(null);
    catBusy.set(true);
    try {
      await fetchOpenOffers();
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handlePrepareCancelOffer = async (offerId: string) => {
    catStatus.set(null);
    catBusy.set(true);
    try {
      const prep = await prepareCancelOfferOp(offerId);
      cancelPrep.set({ offerId, prepId: prep.prepId, review: prep.review });
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handleSubmitCancelOffer = async () => {
    const prep = cancelPrep();
    if (!prep) return;
    catStatus.set(null);
    catBusy.set(true);
    try {
      const res = await submitOfferOp(prep.prepId, actionPasscode(), prep.review.summary);
      actionPasscode.set("");
      cancelPrep.set(null);
      homeTxResult.set({ title: "Offer cancelled", summary: prep.review.summary, res });
      await fetchOpenOffers();
    } catch (err) {
      actionPasscode.set("");
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  const handleSubmitCancelOfferBio = async () => {
    const prep = cancelPrep();
    if (!prep) return;
    catStatus.set(null);
    catBusy.set(true);
    try {
      const res = await submitOfferWithBiometrics(prep.prepId, prep.review.summary);
      cancelPrep.set(null);
      homeTxResult.set({ title: "Offer cancelled", summary: prep.review.summary, res });
      await fetchOpenOffers();
    } catch (err) {
      catStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      catBusy.set(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <If
        when={selectedWallet()}
        else={<OnboardingScreen embedded={true} />}
      >
        {(w) => (
          <View style={{ gap: 14 }}>
            {/* Primary Home Header */}
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <AppBrandMark label="Fresnica" />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <FresnicaButton
                  label="Scan QR"
                  variant="secondary"
                  compact={true}
                  onPress={() => globalScannerOpen.set(true)}
                />
                <FresnicaButton
                  label={discreetMode() ? "Show" : "Hide"}
                  variant="ghost"
                  compact={true}
                  onPress={() => void setDiscreet(!discreetMode())}
                />
                <FresnicaButton
                  label={
                    network() === "testnet"
                      ? "Testnet"
                      : mainnetWriteEnabled()
                        ? "Mainnet · Live"
                        : "Mainnet"
                  }
                  variant="secondary"
                  compact={true}
                  onPress={() => openSettingsRoute("advanced-settings")}
                />
              </View>
            </View>

            {/* Pending Backup Card (only while newly created) */}
            <If when={lastCreatedMnemonic()}>
              {(backup) => (
                <FresnicaCard gap={10}>
                  <SectionTitle
                    eyebrow="Pending Backup"
                    title="Backup recovery phrase"
                    subtitle={`${backup().name} · ${shortAddress(backup().address)}`}
                  />
                  <Text style={{ fontSize: 13, color: appTheme().colors.warning, fontWeight: "600" }}>
                    {backup().phrase}
                  </Text>
                  <If when={pendingBackupChallenge()}>
                    {(ch) => (
                      <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle }}>
                        <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.textPrimary }}>
                          Verify Backup (Proof-of-Backup)
                        </Text>
                        <FieldInput
                          label={`Word #${ch().wordIdxA}`}
                          placeholder={`Enter word #${ch().wordIdxA}`}
                          value={backupWordA()}
                          onChange={(v) => backupWordA.set(v)}
                        />
                        <FieldInput
                          label={`Word #${ch().wordIdxB}`}
                          placeholder={`Enter word #${ch().wordIdxB}`}
                          value={backupWordB()}
                          onChange={(v) => backupWordB.set(v)}
                        />
                        <If when={backupErr()}>
                          {(e) => (
                            <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{e()}</Text>
                          )}
                        </If>
                        <FresnicaButton label="Confirm backup" compact={true} onPress={handleVerifyBackup} />
                      </View>
                    )}
                  </If>
                  <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    <FresnicaButton
                      label="Copy phrase"
                      variant="secondary"
                      compact={true}
                      onPress={() => {
                        void Clipboard.writeText(backup().phrase);
                        statusBanner.set("Copied recovery phrase");
                      }}
                    />
                    <FresnicaButton
                      label="Backup later"
                      variant="secondary"
                      compact={true}
                      onPress={() => void deferPendingBackup()}
                    />
                    <FresnicaButton
                      label="Dismiss backup"
                      variant="ghost"
                      compact={true}
                      onPress={() => {
                        lastCreatedMnemonic.set(null);
                        pendingBackupChallenge.set(null);
                      }}
                    />
                  </View>
                </FresnicaCard>
              )}
            </If>

            {/* Deferred Backup Reminder */}
            <If when={!lastCreatedMnemonic() && isWalletBackupDeferred(w().name)}>
              <FresnicaCard gap={8}>
                <SectionTitle
                  eyebrow="Security Reminder"
                  title="Backup not verified yet"
                  subtitle="Reveal and back up your recovery phrase in Account Details."
                />
                <FresnicaButton
                  label="Open Account Details"
                  variant="secondary"
                  compact={true}
                  onPress={() => homeStack.push("account-details")}
                />
              </FresnicaCard>
            </If>

            <If when={homeTxResult()}>
              {(tr) => (
                <TransactionResult
                  title={tr().title}
                  summary={tr().summary}
                  hash={tr().res.hash}
                  ledger={tr().res.ledger}
                  network={network()}
                  onDone={() => homeTxResult.set(null)}
                />
              )}
            </If>

            {/* Account Summary + Native Balance Hero Card */}
            <FresnicaCard gap={12}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                  <AccountAvatar address={w().address} size={40} />
                  <View style={{ gap: 2, flex: 1 }}>
                    <Text style={{ ...appTheme().typography.sectionTitle, color: appTheme().colors.textPrimary }}>
                      {w().name}
                    </Text>
                    <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                      {`${shortAddress(w().address)} · ${w().protected ? "Protected signer" : "Watch-only"}`}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <FresnicaButton
                    label="Switch"
                    variant="secondary"
                    compact={true}
                    onPress={() => accountPickerOpen.set(true)}
                  />
                  <FresnicaButton
                    label="Details"
                    variant="ghost"
                    compact={true}
                    onPress={() => homeStack.push("account-details")}
                  />
                </View>
              </View>

              <View
                style={{
                  backgroundColor: appTheme().colors.surfaceMuted,
                  borderRadius: appTheme().radii.md,
                  padding: 14,
                  gap: 4,
                }}
              >
                <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                  {t("home.nativeBalance")}
                </Text>
                <Text style={{ fontSize: 28, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                  {discreetMode()
                    ? "•••• XLM"
                    : balanceSnapshot()
                      ? `${balanceSnapshot()!.xlmBalance} XLM`
                      : t("home.notLoaded")}
                </Text>
                <If
                  when={(() => {
                    if (discreetMode()) return null;
                    const snap = balanceSnapshot();
                    const q = freshXlmQuote();
                    if (!snap || !q) return null;
                    const est = estimateFiat(snap.xlmBalance, q.rate);
                    return est ? `≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()} (${q.source})` : null;
                  })()}
                >
                  {(label) => (
                    <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.primary }}>
                      {label()}
                    </Text>
                  )}
                </If>
                <If when={balanceSnapshot()}>
                  {(snap) => (
                    <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                      {snap().exists
                        ? `Seq: ${snap().sequence} · Subentries: ${snap().subentryCount}${snap().homeDomain ? ` · ${snap().homeDomain}` : ""}${snap().fromCache ? " · cached" : ""}`
                        : t("home.unfunded")}
                    </Text>
                  )}
                </If>
              </View>

              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <FresnicaButton label={t("home.refresh")} variant="secondary" compact={true} onPress={() => void refreshHorizon()} />
                <FresnicaButton
                  label="Copy address"
                  variant="ghost"
                  compact={true}
                  onPress={() => {
                    void Clipboard.writeText(w().address);
                    statusBanner.set(`Copied ${shortAddress(w().address)}`);
                  }}
                />
                <If when={network() === "testnet"}>
                  <FresnicaButton
                    label={t("home.friendbot")}
                    variant="secondary"
                    compact={true}
                    onPress={() => void fundSelectedTestnetAccount()}
                  />
                </If>
              </View>
            </FresnicaCard>

            {/* Primary 4 Actions Row (Fresnica Mobile layout) */}
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionTile glyph="↗" label="Send" onPress={() => homeStack.push("send-form")} />
              <ActionTile glyph="⇄" label="Swap" onPress={() => homeStack.push("swap")} />
              <ActionTile glyph="↙" label="Receive" onPress={() => homeStack.push("request")} />
              <ActionTile glyph="≡" label="Markets" onPress={() => homeStack.push("markets")} />
            </View>

            {/* Asset Section Header + Category Chips */}
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", flex: 1 }}>
                <SelectableChip label="Assets" selected={category() === "tokens"} onPress={() => { category.set("tokens"); customPrep.set(null); cancelPrep.set(null); }} />
                <SelectableChip
                  label="Claimable"
                  selected={category() === "claimable"}
                  onPress={() => {
                    category.set("claimable");
                    customPrep.set(null);
                    cancelPrep.set(null);
                    void handleLoadClaimable();
                  }}
                />
                <SelectableChip
                  label="Pools"
                  selected={category() === "pools"}
                  onPress={() => {
                    category.set("pools");
                    customPrep.set(null);
                    cancelPrep.set(null);
                    void handleLoadPools();
                  }}
                />
                <SelectableChip
                  label="Offers"
                  selected={category() === "offers"}
                  onPress={() => {
                    category.set("offers");
                    customPrep.set(null);
                    cancelPrep.set(null);
                    void handleLoadOffers();
                  }}
                />
              </View>
              <FresnicaButton
                label="+ Manage Assets"
                variant="secondary"
                compact={true}
                onPress={() => homeStack.push("manage-assets")}
              />
            </View>

            {/* Category Views */}
            <If when={category() === "tokens"}>
              <FresnicaCard gap={6}>
                <If
                  when={balanceSnapshot()}
                  else={
                    <StateView
                      title="Balances not synced yet"
                      message="Tap Refresh above to load XLM and issued Stellar token balances."
                    />
                  }
                >
                  {(snap) => (
                    <View>
                      <Each of={snap().assets.filter((a) => !a.identity.startsWith("LP:"))} key={(a) => a.identity}>
                        {(asset) => (
                          <ListRow
                            title={asset().identity.split(":")[0] ?? asset().identity}
                            subtitle={(() => {
                              if (asset().identity !== "XLM") return asset().identity;
                              if (discreetMode()) return "Stellar Lumens · Native";
                              const q = freshXlmQuote();
                              const est = q ? estimateFiat(asset().balance, q.rate) : undefined;
                              return est && q
                                ? `Stellar Lumens · ≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()}`
                                : "Stellar Lumens · Native";
                            })()}
                            leading={<TokenAvatar identity={asset().identity} />}
                            trailingText={discreetMode() ? "••••" : asset().balance}
                          />
                        )}
                      </Each>
                    </View>
                  )}
                </If>
              </FresnicaCard>
            </If>

            <If when={category() === "claimable"}>
              <FresnicaCard gap={10}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <SectionTitle title="Claimable Balances" subtitle="Pending ledger balances" />
                  <FresnicaButton label={catBusy() ? "..." : "Reload"} variant="secondary" compact={true} onPress={() => void handleLoadClaimable()} />
                </View>
                <If when={catStatus()}>
                  {(st) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{st()}</Text>}
                </If>
                <If
                  when={claimableBalances().length > 0}
                  else={<StateView title="No claimable balances" message="Tap Reload to query Horizon claimable balances." />}
                >
                  <Each of={claimableBalances()} key={(c) => c.id}>
                    {(cb) => (
                      <ListRow
                        title={`${cb().amount} ${cb().asset.split(":")[0] ?? cb().asset}`}
                        subtitle={`${cb().asset.includes(":") ? `${shortAddress(cb().asset.split(":")[1] ?? "")} · ` : ""}${cb().claimantsCount} claimant(s) · ${cb().id.slice(0, 10)}...`}
                        actionButton={
                          w().protected ? (
                            <FresnicaButton label="Claim" compact={true} onPress={() => void handlePrepareClaim(cb().id)} />
                          ) : (
                            <Text style={{ fontSize: 11, color: appTheme().colors.textTertiary }}>Watch-only</Text>
                          )
                        }
                      />
                    )}
                  </Each>
                </If>
              </FresnicaCard>
            </If>

            <If when={category() === "pools"}>
              <FresnicaCard gap={10}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <SectionTitle title="Liquidity Pools" subtitle="AMM LP shares & reserves" />
                  <FresnicaButton label={catBusy() ? "..." : "Reload"} variant="secondary" compact={true} onPress={() => void handleLoadPools()} />
                </View>
                <If when={catStatus()}>
                  {(st) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{st()}</Text>}
                </If>
                <If
                  when={liquidityPools().length > 0}
                  else={<StateView title="No liquidity pool shares" message="Pool shares held by this account appear here." />}
                >
                  <Each of={liquidityPools()} key={(p) => p.poolId}>
                    {(pool) => (
                      <View style={{ gap: 6 }}>
                        <ListRow
                          title={`Pool ${pool().poolId.slice(0, 10)}...`}
                          subtitle={`Shares: ${pool().shares} / ${pool().totalShares}`}
                          actionButton={
                            <FresnicaButton
                              label="Withdraw"
                              variant="secondary"
                              compact={true}
                              onPress={() => {
                                lpPoolId.set(pool().poolId);
                                lpAmount.set(pool().shares);
                              }}
                            />
                          }
                        />
                        <If when={lpPoolId() === pool().poolId}>
                          <View style={{ gap: 6 }}>
                            <FieldInput label="Shares to withdraw" placeholder="10" value={lpAmount()} onChange={(v) => lpAmount.set(v)} />
                            <View style={{ flexDirection: "row", gap: 8 }}>
                              <View style={{ flex: 1 }}>
                                <FieldInput label="Min Asset A" placeholder="0" value={lpMinA()} onChange={(v) => lpMinA.set(v)} />
                              </View>
                              <View style={{ flex: 1 }}>
                                <FieldInput label="Min Asset B" placeholder="0" value={lpMinB()} onChange={(v) => lpMinB.set(v)} />
                              </View>
                            </View>
                            <FresnicaButton label="Prepare Withdraw" compact={true} onPress={() => void handlePrepareLpWithdraw(pool().poolId)} />
                          </View>
                        </If>
                      </View>
                    )}
                  </Each>
                </If>
              </FresnicaCard>
            </If>

            <If when={category() === "offers"}>
              <FresnicaCard gap={10}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <SectionTitle title="Open SDEX Offers" subtitle="Active limit orders" />
                  <FresnicaButton label={catBusy() ? "..." : "Reload"} variant="secondary" compact={true} onPress={() => void handleLoadOffers()} />
                </View>
                <If when={catStatus()}>
                  {(st) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{st()}</Text>}
                </If>
                <If
                  when={openOffers().length > 0}
                  else={<StateView title="No open offers" message="Create a limit order inside Markets." />}
                >
                  <Each of={openOffers()} key={(o) => o.offerId}>
                    {(offer) => (
                      <ListRow
                        title={`${offer().amount} ${offer().selling} @ ${offer().price}`}
                        subtitle={`For ${offer().buying} · #${offer().offerId}`}
                        actionButton={
                          <FresnicaButton
                            label="Cancel"
                            variant="danger"
                            compact={true}
                            onPress={() => void handlePrepareCancelOffer(offer().offerId)}
                          />
                        }
                      />
                    )}
                  </Each>
                </If>
              </FresnicaCard>
            </If>

            <If when={customPrep()}>
              {(prep) => (
                <FresnicaCard gap={8}>
                  <SectionTitle
                    title={`Confirm ${prep().review.operation}`}
                    subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`}
                  />
                  <FieldInput label="Confirm passcode" placeholder="Enter wallet passcode" value={actionPasscode()} masked={true} onChange={(v) => actionPasscode.set(v)} />
                  <FresnicaButton label="Sign & Submit" disabled={catBusy()} onPress={() => void handleSubmitCustom()} />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton label="Sign with Biometrics" variant="secondary" disabled={catBusy()} onPress={() => void handleSubmitCustomBio()} />
                  </If>
                </FresnicaCard>
              )}
            </If>

            <If when={cancelPrep()}>
              {(prep) => (
                <FresnicaCard gap={8}>
                  <SectionTitle
                    title="Confirm Offer Cancellation"
                    subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`}
                  />
                  <FieldInput label="Cancel passcode" placeholder="Enter wallet passcode" value={actionPasscode()} masked={true} onChange={(v) => actionPasscode.set(v)} />
                  <FresnicaButton label="Sign & Submit Cancel" disabled={catBusy()} onPress={() => void handleSubmitCancelOffer()} />
                  <If when={canUseBiometricTxSigning()}>
                    <FresnicaButton label="Sign with Biometrics" variant="secondary" disabled={catBusy()} onPress={() => void handleSubmitCancelOfferBio()} />
                  </If>
                </FresnicaCard>
              )}
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
