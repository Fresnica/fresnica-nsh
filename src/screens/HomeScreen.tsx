import { Clipboard, Text, View, signal } from "nsh";
import { t } from "../i18n";
import {
  accountDetailsMode,
  addWatchOnlyWallet,
  appTheme,
  balanceSnapshot,
  canUseBiometricTxSigning,
  claimableBalances,
  createProtectedWallet,
  deferPendingBackup,
  discreetMode,
  estimateFiat,
  fetchClaimableBalances,
  fiatCurrency,
  formatFiatDisplay,
  freshXlmQuote,
  fetchLiquidityPools,
  fetchOpenOffers,
  fundSelectedTestnetAccount,
  importMnemonicWallet,
  importSecretWallet,
  isWalletBackupDeferred,
  lastCreatedMnemonic,
  liquidityPools,
  network,
  openOffers,
  pendingBackupChallenge,
  prepareCancelOfferOp,
  prepareClaimBalanceOp,
  prepareLpWithdrawOp,
  receiveMode,
  refreshHorizon,
  selectedWallet,
  sendMode,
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
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SegmentedControl,
  StateView,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";

type HomeCategory = "tokens" | "claimable" | "pools" | "offers";
type AddMode = "watch" | "create" | "phrase" | "import";

export function HomeScreen() {
  const category = signal<HomeCategory>("tokens");
  const addMode = signal<AddMode>("watch");
  const labelInput = signal("");
  const addressInput = signal("");
  const phraseInput = signal("");
  const secretInput = signal("");
  const passcodeInput = signal("");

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

  const handleAddWatch = () => {
    if (addWatchOnlyWallet(addressInput(), labelInput())) {
      addressInput.set("");
      labelInput.set("");
      category.set("tokens");
    }
  };

  const handleCreateWallet = () => {
    if (createProtectedWallet(labelInput(), passcodeInput())) {
      labelInput.set("");
      passcodeInput.set("");
      backupWordA.set("");
      backupWordB.set("");
      backupErr.set(null);
      category.set("tokens");
    }
  };

  const handleImportPhrase = () => {
    if (importMnemonicWallet(labelInput(), phraseInput(), passcodeInput())) {
      labelInput.set("");
      phraseInput.set("");
      passcodeInput.set("");
      category.set("tokens");
    }
  };

  const handleImportSecret = () => {
    if (importSecretWallet(labelInput(), secretInput(), passcodeInput())) {
      labelInput.set("");
      secretInput.set("");
      passcodeInput.set("");
      category.set("tokens");
    }
  };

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
            <View style={{ flexDirection: "row", gap: 8 }}>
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

      <If when={!lastCreatedMnemonic() && selectedWallet() && isWalletBackupDeferred(selectedWallet()!.name)}>
        <FresnicaCard gap={8}>
          <SectionTitle
            eyebrow="Security Reminder"
            title="Backup not verified yet"
            subtitle="Reveal and back up your recovery phrase in Account Details to protect funds."
          />
          <FresnicaButton
            label="Open Account Details"
            variant="secondary"
            compact={true}
            onPress={() => accountDetailsMode.set(true)}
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

      <If
        when={selectedWallet()}
        else={
          <FresnicaCard>
            <SectionTitle
              eyebrow={network().toUpperCase()}
              title={`No ${network()} wallet yet`}
              subtitle="Add a watch-only Stellar address or create/import a protected wallet below."
            />
          </FresnicaCard>
        }
      >
        {(w) => (
          <FresnicaCard gap={12}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                <AccountAvatar address={w().address} size={42} />
                <View style={{ gap: 2, flex: 1 }}>
                  <Text style={{ ...appTheme().typography.sectionTitle, color: appTheme().colors.textPrimary }}>
                    {w().name}
                  </Text>
                  <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                    {`${shortAddress(w().address)} · ${w().protected ? "Protected signer" : "Watch-only"}`}
                  </Text>
                </View>
              </View>
              <FresnicaButton
                label="Copy address"
                variant="secondary"
                compact={true}
                onPress={() => {
                  void Clipboard.writeText(w().address);
                  statusBanner.set(`Copied ${shortAddress(w().address)}`);
                }}
              />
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
              <Text style={{ ...appTheme().typography.title, color: appTheme().colors.textPrimary }}>
                {discreetMode()
                  ? "•••• XLM"
                  : balanceSnapshot()
                    ? `${balanceSnapshot()!.xlmBalance} XLM`
                    : t("home.notLoaded")}
              </Text>
              <If when={(() => {
                if (discreetMode()) return null;
                const snap = balanceSnapshot();
                const q = freshXlmQuote();
                if (!snap || !q) return null;
                const est = estimateFiat(snap.xlmBalance, q.rate);
                return est ? `≈ ${formatFiatDisplay(est, fiatCurrency())} ${fiatCurrency()} (${q.source})` : null;
              })()}>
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
              <FresnicaButton label={t("home.refresh")} compact={true} onPress={() => void refreshHorizon()} />
              <FresnicaButton label={t("home.send")} compact={true} onPress={() => sendMode.set(true)} />
              <FresnicaButton label={t("home.receive")} variant="secondary" compact={true} onPress={() => receiveMode.set(true)} />
              <FresnicaButton label={t("home.details")} variant="secondary" compact={true} onPress={() => accountDetailsMode.set(true)} />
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
        )}
      </If>

      <SegmentedControl
        options={[
          { id: "tokens", label: t("home.tokens") },
          { id: "claimable", label: "Claimable" },
          { id: "pools", label: "Pools" },
          { id: "offers", label: t("home.offers") },
        ]}
        selected={category()}
        onSelect={(id) => {
          category.set(id);
          customPrep.set(null);
          cancelPrep.set(null);
          if (id === "claimable" && selectedWallet()) void handleLoadClaimable();
          if (id === "pools" && selectedWallet()) void handleLoadPools();
          if (id === "offers" && selectedWallet()) void handleLoadOffers();
        }}
      />

      <If when={category() === "tokens"}>
        <FresnicaCard gap={8}>
          <SectionTitle title="Portfolio Assets" subtitle="Live balances synced from Horizon" />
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
            <SectionTitle title="Claimable Balances" subtitle="Pending ledger balances for this account" />
            <FresnicaButton label={catBusy() ? "..." : "Reload"} variant="secondary" compact={true} onPress={() => void handleLoadClaimable()} />
          </View>
          <If when={catStatus()}>
            {(st) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{st()}</Text>}
          </If>
          <If
            when={claimableBalances().length > 0}
            else={
              <StateView title="No claimable balances" message="Tap Reload to query Horizon claimable balances." />
            }
          >
            <Each of={claimableBalances()} key={(c) => c.id}>
              {(cb) => (
                <ListRow
                  title={`${cb().amount} ${cb().asset.split(":")[0] ?? cb().asset}`}
                  subtitle={`${cb().asset.includes(":") ? `${shortAddress(cb().asset.split(":")[1] ?? "")} · ` : ""}${cb().claimantsCount} claimant(s) · ${cb().id.slice(0, 10)}...`}
                  actionButton={
                    selectedWallet()?.protected ? (
                      <FresnicaButton
                        label="Claim"
                        compact={true}
                        onPress={() => void handlePrepareClaim(cb().id)}
                      />
                    ) : (
                      <Text style={{ fontSize: 11, color: appTheme().colors.textTertiary }}>
                        Watch-only
                      </Text>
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
            else={
              <StateView title="No liquidity pool shares" message="Pool shares held by this account appear here." />
            }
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
                </View>
              )}
            </Each>
          </If>
          <If when={lpPoolId()}>
            <View style={{ gap: 8, paddingTop: 8, borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle }}>
              <FieldInput label="LP shares to withdraw" placeholder="1.0" value={lpAmount()} onChange={(v) => lpAmount.set(v)} />
              <FieldInput label="Min asset A" placeholder="0" value={lpMinA()} onChange={(v) => lpMinA.set(v)} />
              <FieldInput label="Min asset B" placeholder="0" value={lpMinB()} onChange={(v) => lpMinB.set(v)} />
              <FresnicaButton label="Prepare Withdraw" onPress={() => void handlePrepareLpWithdraw(lpPoolId())} />
            </View>
          </If>
        </FresnicaCard>
      </If>

      <If when={category() === "offers"}>
        <FresnicaCard gap={10}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <SectionTitle title="Open SDEX Offers" subtitle="Loaded via FresnicaClient::open_offers" />
            <FresnicaButton
              label={catBusy() ? "Loading..." : "Reload"}
              variant="secondary"
              compact={true}
              onPress={() => void handleLoadOffers()}
            />
          </View>
          <If when={catStatus()}>
            {(st) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{st()}</Text>}
          </If>
          <If
            when={openOffers().length > 0}
            else={
              <StateView
                title="No open SDEX offers"
                message="Create a buy or sell offer under Send / Trade -> SDEX, or tap Reload."
              />
            }
          >
            <Each of={openOffers()} key={(o) => o.offerId}>
              {(offer) => (
                <ListRow
                  title={`${offer().amount} ${offer().selling} -> ${offer().buying}`}
                  subtitle={`Offer #${offer().offerId} · price ${offer().price}`}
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
            <FieldInput
              label="Confirm passcode"
              placeholder="Enter wallet passcode"
              value={actionPasscode()}
              masked={true}
              onChange={(v) => actionPasscode.set(v)}
            />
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
            <FieldInput
              label="Cancel passcode"
              placeholder="Enter wallet passcode"
              value={actionPasscode()}
              masked={true}
              onChange={(v) => actionPasscode.set(v)}
            />
            <FresnicaButton label="Sign & Submit Cancel" disabled={catBusy()} onPress={() => void handleSubmitCancelOffer()} />
            <If when={canUseBiometricTxSigning()}>
              <FresnicaButton label="Sign with Biometrics" variant="secondary" disabled={catBusy()} onPress={() => void handleSubmitCancelOfferBio()} />
            </If>
          </FresnicaCard>
        )}
      </If>

      <FresnicaCard gap={10}>
        <SectionTitle
          title="Add wallet or watch account"
          subtitle="Stored in fresnica-client WalletStorage (zero plaintext secrets)"
        />
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          <FresnicaButton
            label={addMode() === "watch" ? "Watch-only ✓" : "Watch-only"}
            variant="secondary"
            compact={true}
            onPress={() => addMode.set("watch")}
          />
          <FresnicaButton
            label={addMode() === "create" ? "Create new ✓" : "Create new"}
            variant="secondary"
            compact={true}
            onPress={() => addMode.set("create")}
          />
          <FresnicaButton
            label={addMode() === "phrase" ? "Import phrase ✓" : "Import phrase"}
            variant="secondary"
            compact={true}
            onPress={() => addMode.set("phrase")}
          />
          <FresnicaButton
            label={addMode() === "import" ? "Import secret ✓" : "Import secret"}
            variant="secondary"
            compact={true}
            onPress={() => addMode.set("import")}
          />
        </View>

        <FieldInput
          label="Wallet name"
          placeholder="Primary"
          value={labelInput()}
          onChange={(v) => labelInput.set(v)}
        />

        <If when={addMode() === "watch"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Public Stellar address"
              placeholder="G..."
              value={addressInput()}
              onChange={(v) => addressInput.set(v)}
            />
            <FresnicaButton label="Add watch account" onPress={handleAddWatch} />
          </View>
        </If>

        <If when={addMode() === "create"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Passcode"
              placeholder="At least 4 characters"
              value={passcodeInput()}
              masked={true}
              onChange={(v) => passcodeInput.set(v)}
            />
            <FresnicaButton label="Generate 12-word wallet" onPress={handleCreateWallet} />
          </View>
        </If>

        <If when={addMode() === "phrase"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Recovery phrase (12 or 24 words)"
              placeholder="word1 word2 ..."
              value={phraseInput()}
              onChange={(v) => phraseInput.set(v)}
            />
            <FieldInput
              label="Passcode"
              placeholder="Protect imported wallet"
              value={passcodeInput()}
              masked={true}
              onChange={(v) => passcodeInput.set(v)}
            />
            <FresnicaButton label="Import recovery phrase" onPress={handleImportPhrase} />
          </View>
        </If>

        <If when={addMode() === "import"}>
          <View style={{ gap: 10 }}>
            <FieldInput
              label="Secret key (S...)"
              placeholder="S..."
              value={secretInput()}
              masked={true}
              onChange={(v) => secretInput.set(v)}
            />
            <FieldInput
              label="Passcode"
              placeholder="Protect imported key"
              value={passcodeInput()}
              masked={true}
              onChange={(v) => passcodeInput.set(v)}
            />
            <FresnicaButton label="Import secret key" onPress={handleImportSecret} />
          </View>
        </If>
      </FresnicaCard>
    </View>
  );
}
