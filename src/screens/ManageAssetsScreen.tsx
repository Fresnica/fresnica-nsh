import { Scroll, Text, View, computed, signal } from "nsh";
import { t } from "../i18n";
import { canRemoveIssuedBalance } from "../core/ref/assetDetails";
import { addAssetSheetOpen, homeStack } from "../state/navigation";
import {
  appTheme,
  balanceSnapshot,
  canUseBiometricTxSigning,
  formatDisplayAmount,
  network,
  prepareTrustlineOp,
  refreshHorizon,
  selectedWallet,
  shortAddress,
  submitTrustlineOp,
  submitTrustlineWithBiometrics,
  walletDisplayName,
} from "../state/wallet";
import type { SubmitResult, TrustlineReview } from "../types";
import { AddAssetSheet } from "../ui/AddAssetSheet";
import {
  AccountAvatar,
  BottomSheet,
  FieldInput,
  FresnicaButton,
  GroupedCard,
  IconButton,
  ListRow,
  ReviewDetails,
  StateView,
  SubpageHeader,
  TokenAvatar,
  TransactionResult,
} from "../ui/components";

export function ManageAssetsScreen() {
  const editAsset = signal<string | null>(null);
  const editLimit = signal("");
  const trustPrep = signal<{ prepId: string; review: TrustlineReview } | null>(null);
  const passcode = signal("");
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const txResult = signal<SubmitResult | null>(null);

  const canSign = computed(() => Boolean(selectedWallet()?.protected));

  const trustlines = computed(() => {
    const snap = balanceSnapshot();
    if (!snap || !snap.exists) return [];
    return snap.assets.filter((a) => a.identity !== "XLM" && !a.identity.startsWith("LP:"));
  });

  const canRemove = (identity: string): boolean => {
    if (!canSign()) return false;
    const [code, issuer] = identity.split(":");
    const line = (balanceSnapshot()?.balanceLines ?? []).find(
      (l) => l.asset.kind === "credit" && l.asset.code === code && l.asset.issuer === issuer,
    );
    if (line) return canRemoveIssuedBalance(line);
    const asset = trustlines().find((a) => a.identity === identity);
    return asset ? /^0(\.0+)?$/.test(asset.balance.trim()) : false;
  };

  const handlePrepare = async (identity: string, kind: "limit" | "remove", limit = "") => {
    if (!canSign()) {
      errMsg.set(t("common.readOnlyCannotSign"));
      return;
    }
    errMsg.set(null);
    txResult.set(null);
    busy.set(true);
    try {
      const res = await prepareTrustlineOp(identity, kind, limit);
      editAsset.set(null);
      trustPrep.set(res);
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleSign = async (useBio: boolean) => {
    const p = trustPrep();
    if (!p) return;
    errMsg.set(null);
    busy.set(true);
    try {
      const summary = `${p.review.operation} ${p.review.asset}`;
      const res = useBio
        ? await submitTrustlineWithBiometrics(p.prepId, summary)
        : await submitTrustlineOp(p.prepId, passcode(), summary);
      passcode.set("");
      trustPrep.set(null);
      txResult.set(res);
      await refreshHorizon({ force: true });
    } catch (err) {
      errMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("home.manageAssets")}
        onBack={() => homeStack.pop()}
        trailing={
          <If when={canSign()}>
            <IconButton
              icon="plus"
              accessibilityLabel={t("home.addAsset")}
              onPress={() => addAssetSheetOpen.set(true)}
            />
          </If>
        }
      />

      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <If when={selectedWallet()}>
            {(w) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <AccountAvatar address={w().address} size={36} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
                    {walletDisplayName(w())}
                  </Text>
                  <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>
                    {shortAddress(w().address)}
                  </Text>
                </View>
              </View>
            )}
          </If>

          <If when={txResult()}>
            {(res) => (
              <TransactionResult
                title={t("common.txSubmitted")}
                hash={res().hash}
            status={res().status}
            network={res().network}
                ledger={res().ledger ?? undefined}
                onDone={() => txResult.set(null)}
              />
            )}
          </If>

          <If when={errMsg()}>
            {(err) => (
              <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
            )}
          </If>

          <If
            when={trustlines().length > 0}
            else={
              <View style={{ gap: 12 }}>
                <StateView
                  icon="layers"
                  title={t("home.manageAssets")}
                  message={t("assets.customTrustline")}
                />
                <If when={canSign()}>
                  <FresnicaButton
                    label={t("home.addAsset")}
                    icon="plus"
                    onPress={() => addAssetSheetOpen.set(true)}
                  />
                </If>
              </View>
            }
          >
            <GroupedCard>
              <Each of={trustlines()} key={(a) => a.identity}>
                {(asset, idx) => (
                  <ListRow
                    leading={<TokenAvatar identity={asset().identity} size={38} />}
                    title={asset().identity.split(":")[0] ?? asset().identity}
                    subtitle={`${formatDisplayAmount(asset().balance)} · ${shortAddress(asset().identity.split(":")[1] ?? "")}`}
                    last={idx() === trustlines().length - 1}
                    trailing={
                      <If when={canSign()}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <IconButton
                            icon="pencil"
                            size={16}
                            color={appTheme().colors.textSecondary}
                            accessibilityLabel={t("assets.editLimit")}
                            onPress={() => {
                              editAsset.set(asset().identity);
                              editLimit.set("");
                            }}
                          />
                          <If when={canRemove(asset().identity)}>
                            <IconButton
                              icon="trash2"
                              size={16}
                              color={appTheme().colors.negative}
                              accessibilityLabel={t("common.remove")}
                              onPress={() => void handlePrepare(asset().identity, "remove")}
                            />
                          </If>
                        </View>
                      </If>
                    }
                  />
                )}
              </Each>
            </GroupedCard>
          </If>

          <If when={canSign() && trustlines().length > 0}>
            <FresnicaButton
              label={t("home.addAsset")}
              icon="plus"
              onPress={() => addAssetSheetOpen.set(true)}
            />
          </If>
        </View>
      </Scroll>

      {/* Edit Trustline Limit Sheet */}
      <BottomSheet open={editAsset() !== null} title={t("assets.editLimit")} onClose={() => editAsset.set(null)}>
        <FieldInput label={t("assets.limit")} placeholder="1000" value={editLimit()} onChange={(v) => editLimit.set(v)} />
        <FresnicaButton
          label={t("common.confirm")}
          disabled={busy() || !editLimit().trim()}
          onPress={() => {
            const id = editAsset();
            if (id) void handlePrepare(id, "limit", editLimit().trim());
          }}
        />
      </BottomSheet>

      {/* Review Trustline Sheet */}
      <BottomSheet sensitive={true} open={trustPrep() !== null} title={t("common.reviewTx")} onClose={() => trustPrep.set(null)}>
        <If when={trustPrep()}>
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
            </View>
          )}
        </If>
      </BottomSheet>

      <AddAssetSheet />
    </View>
  );
}
