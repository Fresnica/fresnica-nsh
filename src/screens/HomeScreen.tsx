import { Clipboard, Text, View, signal } from "nsh";
import { t } from "../i18n";
import {
  accountDetailsMode,
  addWatchOnlyWallet,
  appTheme,
  balanceSnapshot,
  createProtectedWallet,
  discreetMode,
  fetchOpenOffers,
  fundSelectedTestnetAccount,
  importMnemonicWallet,
  importSecretWallet,
  lastCreatedMnemonic,
  network,
  openOffers,
  prepareCancelOfferOp,
  receiveMode,
  refreshHorizon,
  selectedWallet,
  sendMode,
  shortAddress,
  statusBanner,
  submitOfferOp,
} from "../state/wallet";
import type { OfferReview } from "../types";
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
} from "../ui/components";

type HomeCategory = "tokens" | "offers" | "add";
type AddMode = "watch" | "create" | "phrase" | "import";

export function HomeScreen() {
  const category = signal<HomeCategory>("tokens");
  const addMode = signal<AddMode>("watch");
  const labelInput = signal("");
  const addressInput = signal("");
  const phraseInput = signal("");
  const secretInput = signal("");
  const passcodeInput = signal("");

  const cancelPrep = signal<{ offerId: string; prepId: string; review: OfferReview } | null>(null);
  const cancelPasscode = signal("");
  const offerBusy = signal(false);
  const offerStatus = signal<string | null>(null);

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

  const handleLoadOffers = async () => {
    offerStatus.set(null);
    offerBusy.set(true);
    try {
      await fetchOpenOffers();
    } catch (err) {
      offerStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      offerBusy.set(false);
    }
  };

  const handlePrepareCancelOffer = async (offerId: string) => {
    offerStatus.set(null);
    offerBusy.set(true);
    try {
      const prep = await prepareCancelOfferOp(offerId);
      cancelPrep.set({ offerId, prepId: prep.prepId, review: prep.review });
    } catch (err) {
      offerStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      offerBusy.set(false);
    }
  };

  const handleSubmitCancelOffer = async () => {
    const prep = cancelPrep();
    if (!prep) return;
    offerStatus.set(null);
    offerBusy.set(true);
    try {
      const res = await submitOfferOp(prep.prepId, cancelPasscode(), prep.review.summary);
      cancelPasscode.set("");
      cancelPrep.set(null);
      offerStatus.set(`Cancelled offer #${prep.offerId} · hash ${res.hash.slice(0, 12)}...`);
      await fetchOpenOffers();
    } catch (err) {
      cancelPasscode.set("");
      offerStatus.set(err instanceof Error ? err.message : String(err));
    } finally {
      offerBusy.set(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <If when={lastCreatedMnemonic()}>
        {(backup) => (
          <FresnicaCard gap={8}>
            <SectionTitle
              eyebrow="Pending Backup"
              title="Backup recovery phrase"
              subtitle={`${backup().name} · ${shortAddress(backup().address)}`}
            />
            <Text style={{ fontSize: 13, color: appTheme().colors.warning, fontWeight: "600" }}>
              {backup().phrase}
            </Text>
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
                label="Dismiss backup"
                variant="ghost"
                compact={true}
                onPress={() => lastCreatedMnemonic.set(null)}
              />
            </View>
          </FresnicaCard>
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
          { id: "offers", label: t("home.offers") },
          { id: "add", label: t("home.addWallet") },
        ]}
        selected={category()}
        onSelect={(id) => {
          category.set(id);
          if (id === "offers" && selectedWallet()) {
            void handleLoadOffers();
          }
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
                <Each of={snap().assets} key={(a) => a.identity}>
                  {(asset) => (
                    <ListRow
                      title={asset().identity.split(":")[0] ?? asset().identity}
                      subtitle={
                        asset().identity === "XLM"
                          ? "Stellar Lumens · Native"
                          : asset().identity
                      }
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

      <If when={category() === "offers"}>
        <FresnicaCard gap={10}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <SectionTitle title="Open SDEX Offers" subtitle="Loaded via FresnicaClient::open_offers" />
            <FresnicaButton
              label={offerBusy() ? "Loading..." : "Reload"}
              variant="secondary"
              compact={true}
              onPress={() => void handleLoadOffers()}
            />
          </View>

          <If when={offerStatus()}>
            {(st) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{st()}</Text>
            )}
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

          <If when={cancelPrep()}>
            {(prep) => (
              <View style={{ gap: 8, paddingTop: 8, borderTopWidth: 1, borderColor: appTheme().colors.separatorSubtle }}>
                <SectionTitle
                  title="Confirm Offer Cancellation"
                  subtitle={`${prep().review.summary} · fee ${prep().review.feeXlm} XLM`}
                />
                <FieldInput
                  label="Cancel passcode"
                  placeholder="Enter wallet passcode"
                  value={cancelPasscode()}
                  masked={true}
                  onChange={(v) => cancelPasscode.set(v)}
                />
                <FresnicaButton
                  label="Sign & Submit Cancel"
                  disabled={offerBusy()}
                  onPress={() => void handleSubmitCancelOffer()}
                />
              </View>
            )}
          </If>
        </FresnicaCard>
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
