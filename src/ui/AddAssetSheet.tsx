import { Text, View, computed, signal } from "nsh";
import { t } from "../i18n";
import { addAssetSheetOpen } from "../state/navigation";
import {
  appTheme,
  assetCatalog,
  canUseBiometricTxSigning,
  ensureTokenIcon,
  fetchAssetCatalog,
  ledgerReadScopeKey,
  isSupersededLedgerRead,
  network,
  prepareTrustlineOp,
  refreshHorizon,
  selectedWallet,
  shortAddress,
  submitTrustlineOp,
  submitTrustlineWithBiometrics,
} from "../state/wallet";
import type { SubmitResult, TrustlineReview } from "../types";
import {
  BottomSheet,
  FieldInput,
  FresnicaButton,
  GroupedCard,
  ListRow,
  ReviewDetails,
  SearchBar,
  TokenAvatar,
  TransactionResult,
} from "./components";

export function AddAssetSheet() {
  const query = signal("");
  const code = signal("");
  const issuer = signal("");
  const prep = signal<{ prepId: string; review: TrustlineReview } | null>(null);
  const passcode = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const txResult = signal<SubmitResult | null>(null);

  const filtered = computed(() => {
    const q = query().trim().toLowerCase();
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

  let catalogTicket=0, catalogPending=false;
  const resetAndClose = () => {
    if(catalogPending){++catalogTicket;catalogPending=false;busy.set(false);}
    prep.set(null);
    passcode.set("");
    errMsg.set(null);
    txResult.set(null);
    addAssetSheetOpen.set(false);
  };

  const handleLoadCatalog = async () => {
    const ticket=++catalogTicket,key=ledgerReadScopeKey();
    catalogPending=true;
    errMsg.set(null);
    busy.set(true);
    try {
      const entries=await fetchAssetCatalog(true);
      if(ticket!==catalogTicket || ledgerReadScopeKey()!==key || !addAssetSheetOpen())return;
      for (const entry of entries.slice(0, 16)) {
        if (entry.image) void ensureTokenIcon(entry.identity, entry.image);
      }
    } catch (err) {
      if(ticket===catalogTicket && ledgerReadScopeKey()===key && addAssetSheetOpen() && !isSupersededLedgerRead(err)) errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      if(ticket===catalogTicket){catalogPending=false;busy.set(false);}
    }
  };

  const handlePrepare = async (identity: string) => {
    if (!selectedWallet()?.protected) {
      errMsg.set(t("common.readOnlyCannotSign"));
      return;
    }
    errMsg.set(null);
    txResult.set(null);
    busy.set(true);
    try {
      const res = await prepareTrustlineOp(identity, "add", "");
      prep.set(res);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSign = async (useBio: boolean) => {
    const p = prep();
    if (!p) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const summary = `${p.review.operation} ${p.review.asset}`;
      const res = useBio
        ? await submitTrustlineWithBiometrics(p.prepId, summary)
        : await submitTrustlineOp(p.prepId, passcode(), summary);
      passcode.set("");
      prep.set(null);
      txResult.set(res);
      await refreshHorizon({ force: true });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <BottomSheet
      sensitive={true}
      open={addAssetSheetOpen()}
      title={t("home.addAsset")}
      onClose={resetAndClose}
    >
      <If when={txResult()}>
        {(res) => (
          <TransactionResult
            title={t("common.txSubmitted")}
            hash={res().hash}
            status={res().status}
            network={res().network}
            ledger={res().ledger ?? undefined}
            onDone={resetAndClose}
          />
        )}
      </If>

      <If when={txResult() ? null : prep()}>
        {(p) => (
          <View style={{ gap: 12 }}>
            <ReviewDetails
              title={t("common.reviewTx")}
              rows={[
                { label: t("send.asset"), value: p().review.asset },
                { label: t("common.action"), value: p().review.operation },
                { label: t("common.fee"), value: `${p().review.feeXlm} XLM` },
                { label: t("network.manageTitle"), value: network() },
              ]}
            />
            <If when={errMsg()}>
              {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
            </If>
            <If when={canUseBiometricTxSigning()}>
              <FresnicaButton
                label={t("dapps.sign.biometric")}
                icon="fingerprint"
                disabled={busy()}
                onPress={() => void handleSign(true)}
              />
            </If>
            <FieldInput
              label={t("common.passcode")}
              placeholder="••••••"
              value={passcode()}
              masked={true}
              onChange={(v) => passcode.set(v)}
            />
            <FresnicaButton
              label={t("common.signAndSubmit")}
              disabled={busy() || !passcode().trim()}
              onPress={() => void handleSign(false)}
            />
            <FresnicaButton label={t("common.cancel")} variant="secondary" onPress={() => prep.set(null)} />
          </View>
        )}
      </If>

      <If when={!txResult() && !prep()}>
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <View style={{ flex: 1 }}>
              <SearchBar
                placeholder={t("assets.searchCatalog")}
                value={query()}
                onChange={(v) => query.set(v)}
              />
            </View>
            <FresnicaButton
              label={t("common.refresh")}
              variant="secondary"
              compact={true}
              disabled={busy()}
              onPress={() => void handleLoadCatalog()}
            />
          </View>

          <If when={filtered().length > 0}>
            <GroupedCard>
              <Each of={filtered()} key={(e) => e.identity}>
                {(entry, idx) => (
                  <ListRow
                    leading={<TokenAvatar identity={entry().identity} size={36} />}
                    title={entry().name || entry().identity.split(":")[0] || entry().identity}
                    subtitle={entry().domain || shortAddress(entry().identity.split(":")[1] ?? "")}
                    last={idx() === filtered().length - 1}
                    trailing={
                      <FresnicaButton
                        label={t("home.assetsAdd")}
                        compact={true}
                        disabled={busy()}
                        onPress={() => void handlePrepare(entry().identity)}
                      />
                    }
                  />
                )}
              </Each>
            </GroupedCard>
          </If>

          <View style={{ gap: 8, paddingTop: 4 }}>
            <Text style={{ fontSize: 13, fontWeight: "700", color: appTheme().colors.textSecondary }}>
              {t("assets.customTrustline")}
            </Text>
            <FieldInput
              label={t("assets.code")}
              placeholder="USDC"
              value={code()}
              onChange={(v) => code.set(v)}
            />
            <FieldInput
              label={t("assets.issuer")}
              placeholder="G..."
              value={issuer()}
              onChange={(v) => issuer.set(v)}
            />
            <FresnicaButton
              label={t("home.addAsset")}
              disabled={busy() || !code().trim() || !issuer().trim()}
              onPress={() => void handlePrepare(`${code().trim()}:${issuer().trim()}`)}
            />
          </View>

          <If when={errMsg()}>
            {(err) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>}
          </If>
        </View>
      </If>
    </BottomSheet>
  );
}
