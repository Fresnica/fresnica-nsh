// RN -> NSH port of ref-mobile/src/features/trustlines/AddAssetSheet.tsx & ContractAssetsPanel.tsx
// StyleSheet/Modal/FlatList replaced with inline theme styles, Segmented tabs, Scroll, signal/computed.
// Soroban metadata/balance formatting reuses verbatim src/core/ref/contractAssets.ts; RPC simulation & redb store run in Rust.
import { Scroll, Text, View, computed, signal } from "nsh";
import { t } from "../i18n";
import { formatContractBalance } from "../core/ref/contractAssets";
import { homeStack } from "../state/navigation";
import {
  appTheme,
  assetCatalog,
  canUseBiometricTxSigning,
  contractTokens,
  discoverAnchor,
  ensureTokenIcon,
  fetchAssetCatalog,
  formatDisplayAmount,
  network,
  prepareTrustlineOp,
  refreshContractToken,
  removeContractToken,
  selectedWallet,
  shortAddress,
  submitTrustlineOp,
  submitTrustlineWithBiometrics,
  trackContractToken,
} from "../state/wallet";
import type { AnchorDiscoveryInfo, SubmitResult, TrustlineReview } from "../types";
import {
  FieldInput,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SelectableChip,
  StateView,
  SubpageHeader,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";

type AssetManagerTab = "catalog" | "classic" | "soroban";

export function ManageAssetsScreen() {
  const tab = signal<AssetManagerTab>("classic");
  const catalogQuery = signal("");
  const trustAsset = signal("");
  const trustAction = signal<"add" | "limit" | "remove">("add");
  const trustLimit = signal("");
  const trustPrep = signal<{ prepId: string; review: TrustlineReview } | null>(null);
  const passcode = signal("");
  const anchorAsset = signal("");
  const anchorInfo = signal<AnchorDiscoveryInfo | null>(null);
  const contractInput = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const txResult = signal<{ title: string; summary: string; res: SubmitResult } | null>(null);

  const isMainnetLocked = () => !selectedWallet()?.protected;

  const filteredCatalog = computed(() => {
    const q = catalogQuery().trim().toLowerCase();
    const list = assetCatalog();
    if (!q) return list.slice(0, 12);
    return list
      .filter(
        (a) =>
          a.identity.toLowerCase().includes(q) ||
          (a.domain ?? "").toLowerCase().includes(q) ||
          (a.name ?? "").toLowerCase().includes(q),
      )
      .slice(0, 12);
  });

  const handleLoadCatalog = async () => {
    errMsg.set(null);
    busy.set(true);
    try {
      await fetchAssetCatalog(true);
      for (const entry of assetCatalog().slice(0, 16)) {
        if (entry.image) void ensureTokenIcon(entry.identity, entry.image);
      }
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handlePrepareTrustline = async () => {
    errMsg.set(null);
    txResult.set(null);
    trustPrep.set(null);
    if (isMainnetLocked()) {
      errMsg.set("Mainnet submission is locked in preview builds");
      return;
    }
    busy.set(true);
    try {
      trustPrep.set(await prepareTrustlineOp(trustAsset(), trustAction(), trustLimit()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitTrustline = async () => {
    const prep = trustPrep();
    if (!prep) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.asset}`;
      const res = await submitTrustlineOp(prep.prepId, passcode(), summary);
      passcode.set("");
      trustPrep.set(null);
      txResult.set({ title: "Trustline submitted", summary, res });
    } catch (err) {
      passcode.set("");
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSubmitTrustlineBio = async () => {
    const prep = trustPrep();
    if (!prep) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const summary = `${prep.review.operation} ${prep.review.asset}`;
      const res = await submitTrustlineWithBiometrics(prep.prepId, summary);
      trustPrep.set(null);
      txResult.set({ title: "Trustline submitted", summary, res });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleDiscoverAnchor = async () => {
    errMsg.set(null);
    busy.set(true);
    try {
      anchorInfo.set(await discoverAnchor(anchorAsset()));
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleTrackContract = async () => {
    errMsg.set(null);
    const cid = contractInput().trim().toUpperCase();
    if (!/^C[A-Z2-7]{55}$/.test(cid)) {
      errMsg.set("Invalid Soroban contract ID (expected C... 56 chars)");
      return;
    }
    busy.set(true);
    try {
      await trackContractToken(cid);
      contractInput.set("");
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleRefreshContract = async (cid: string) => {
    errMsg.set(null);
    busy.set(true);
    try {
      await refreshContractToken(cid);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleRemoveContract = (cid: string) => {
    errMsg.set(null);
    try {
      removeContractToken(cid);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader title="Manage Assets" subtitle="Trustlines, Catalog & Soroban" onBack={() => homeStack.pop()} />
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <SelectableChip label={t("assets.catalog")} selected={tab() === "catalog"} onPress={() => { errMsg.set(null); tab.set("catalog"); }} />
            <SelectableChip label={t("assets.classic")} selected={tab() === "classic"} onPress={() => { errMsg.set(null); tab.set("classic"); }} />
            <SelectableChip label={t("assets.soroban")} selected={tab() === "soroban"} onPress={() => { errMsg.set(null); tab.set("soroban"); }} />
          </View>

          <If when={txResult()}>
            {(tr) => (
              <TransactionResult
                title={tr().title}
                summary={tr().summary}
                hash={tr().res.hash}
                ledger={tr().res.ledger}
                network={network()}
                onDone={() => txResult.set(null)}
              />
            )}
          </If>

          <If when={errMsg()}>
            {(err) => (
              <FresnicaCard>
                <Text style={{ color: appTheme().colors.negative, fontSize: 12 }}>{err()}</Text>
              </FresnicaCard>
            )}
          </If>

          <If when={tab() === "catalog"}>
            <FresnicaCard gap={10}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <SectionTitle title="Verified Asset Catalog" subtitle="Public Stellar asset directory" />
                <FresnicaButton label="Load catalog" variant="secondary" compact={true} disabled={busy()} onPress={() => void handleLoadCatalog()} />
              </View>
              <FieldInput label="Search catalog" placeholder="USDC, domain, or issuer" value={catalogQuery()} onChange={(v) => catalogQuery.set(v)} />
              <If
                when={filteredCatalog().length > 0}
                else={
                  <StateView
                    icon="layers"
                    title="No catalog items"
                    message="Tap Load catalog to fetch verified Stellar assets."
                  />
                }
              >
                <View style={{ gap: 4 }}>
                  <Each of={filteredCatalog()} key={(a) => a.identity}>
                    {(entry) => (
                      <ListRow
                        leading={<TokenAvatar identity={entry().identity} size={34} />}
                        title={entry().identity.split(":")[0] ?? entry().identity}
                        subtitle={`${entry().domain || entry().source}${entry().name ? ` · ${entry().name}` : ""}`}
                        trailing={
                          <FresnicaButton
                            label="Select"
                            variant="secondary"
                            compact={true}
                            onPress={() => {
                              trustAsset.set(entry().identity);
                              tab.set("classic");
                            }}
                          />
                        }
                      />
                    )}
                  </Each>
                </View>
              </If>
            </FresnicaCard>
          </If>

          <If when={tab() === "classic"}>
            <View style={{ gap: 14 }}>
              <FresnicaCard gap={10}>
                <SectionTitle title="Trustline" subtitle="Add, adjust limit, or remove an issued Stellar asset" />
                <FieldInput label="Asset (CODE:ISSUER)" placeholder="USDC:G..." value={trustAsset()} onChange={(v) => trustAsset.set(v)} />
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  <SelectableChip label="Add" selected={trustAction() === "add"} onPress={() => trustAction.set("add")} />
                  <SelectableChip label="Limit" selected={trustAction() === "limit"} onPress={() => trustAction.set("limit")} />
                  <SelectableChip label="Remove" selected={trustAction() === "remove"} onPress={() => trustAction.set("remove")} />
                </View>
                <FieldInput label="Limit (optional)" placeholder="1000" value={trustLimit()} onChange={(v) => trustLimit.set(v)} />
                <FresnicaButton label={busy() ? "Preparing..." : "Prepare Trustline"} disabled={busy()} onPress={() => void handlePrepareTrustline()} />
              </FresnicaCard>

              <If when={trustPrep()}>
                {(prep) => (
                  <FresnicaCard gap={10}>
                    <SectionTitle title="Trustline Review" subtitle={`${prep().review.operation} · ${prep().review.asset} · fee ${prep().review.feeXlm} XLM`} />
                    <FieldInput label="Signing passcode" placeholder="Enter wallet passcode" value={passcode()} masked={true} onChange={(v) => passcode.set(v)} />
                    <FresnicaButton label="Sign & Submit Trustline" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitTrustline()} />
                    <If when={canUseBiometricTxSigning()}>
                      <FresnicaButton label="Sign Trustline with Biometrics" variant="secondary" disabled={busy() || isMainnetLocked()} onPress={() => void handleSubmitTrustlineBio()} />
                    </If>
                  </FresnicaCard>
                )}
              </If>

              <FresnicaCard gap={8}>
                <SectionTitle title="Anchor Discovery" subtitle="SEP-6 / SEP-10 / SEP-24 stellar.toml" />
                <FieldInput label="Issued Asset (CODE:ISSUER)" placeholder="USDC:G..." value={anchorAsset()} onChange={(v) => anchorAsset.set(v)} />
                <FresnicaButton label="Discover anchor" variant="secondary" onPress={() => void handleDiscoverAnchor()} />
                <If when={anchorInfo()}>
                  {(info) => (
                    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                      {`Domain: ${info().home_domain} · SEP-10: ${info().capabilities.web_auth_url || "none"} · SEP-24: ${info().capabilities.sep24_url || "none"}`}
                    </Text>
                  )}
                </If>
              </FresnicaCard>
            </View>
          </If>

          <If when={tab() === "soroban"}>
            <View style={{ gap: 14 }}>
              <FresnicaCard gap={10}>
                <SectionTitle
                  title="Soroban Contract Token"
                  subtitle="Track SAC tokens via read-only RPC simulation (no signing or submission)"
                />
                <FieldInput
                  label="Contract ID (C...)"
                  placeholder="C..."
                  value={contractInput()}
                  onChange={(v) => contractInput.set(v)}
                />
                <FresnicaButton
                  label={busy() ? "Reading..." : "Track Soroban Token"}
                  disabled={busy() || !selectedWallet()}
                  onPress={() => void handleTrackContract()}
                />
              </FresnicaCard>

              <FresnicaCard gap={8}>
                <SectionTitle
                  title={t("assets.contractTokens")}
                  subtitle={`${network().toUpperCase()} · ${contractTokens().length} tracked`}
                />
                <If
                  when={contractTokens().length > 0}
                  else={
                    <StateView
                      icon="layers"
                      title="No contract tokens"
                      message="Enter a valid Soroban C... token contract ID above to read metadata and balance."
                    />
                  }
                >
                  <View style={{ gap: 8 }}>
                    <Each of={contractTokens()} key={(tok) => tok.contractId}>
                      {(tok) => {
                        const balObj = tok().balance;
                        const formatted = balObj
                          ? formatContractBalance(balObj.baseUnits, tok().metadata.decimals)
                          : undefined;
                        const balLabel = formatted
                          ? `${formatDisplayAmount(formatted)} ${tok().metadata.symbol}`
                          : t("assets.balanceUnavailable");
                        return (
                          <View style={{ gap: 6 }}>
                            <ListRow
                              title={`${tok().metadata.symbol} · ${tok().metadata.name}`}
                              subtitle={`${shortAddress(tok().contractId)} · ${balLabel}`}
                            />
                            <View style={{ flexDirection: "row", gap: 8 }}>
                              <FresnicaButton
                                label="Refresh"
                                variant="secondary"
                                compact={true}
                                disabled={busy()}
                                onPress={() => void handleRefreshContract(tok().contractId)}
                              />
                              <FresnicaButton
                                label="Remove"
                                variant="secondary"
                                compact={true}
                                onPress={() => handleRemoveContract(tok().contractId)}
                              />
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </FresnicaCard>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
