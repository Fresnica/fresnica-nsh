import {authorizationErrorText} from "../core/transactionErrorPresentation";
import { Scroll, Text, View, computed, signal, cleanup, effect } from "nsh";
import { t } from "../i18n";
import { bindReviewAuthorization,createTransactionAuthorization,signingReviewContext,TransactionAuthorizationFields } from "../ui/TransactionAuthorization";
import type {ReviewAuthorizationStamp} from "../core/reviewAuthorization";
import {trustlineReviewRows,trustlineSummary} from "../core/trustlinePresentation";
import { canRemoveIssuedBalance } from "../core/ref/assetDetails";
import { addAssetSheetOpen, homeStack } from "../state/navigation";
import {
  appTheme,
  balanceSnapshot,
  ledgerReadScopeKey,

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
  const trustPrep = signal<{ prepId: string; review: TrustlineReview; authorization:ReviewAuthorizationStamp } | null>(null);
  const busy = signal(false);
  const errMsg = signal<string | null>(null);
  const txResult = signal<SubmitResult | null>(null);

  const canSign = computed(() => !!signingReviewContext("manage-assets"));
  let disposed=false,preparationTicket=0;
  cleanup(()=>{disposed=true;++preparationTicket;});
  let lastScope=ledgerReadScopeKey();
  effect(()=>{const key=ledgerReadScopeKey();if(key!==lastScope){lastScope=key;++preparationTicket;queueMicrotask(()=>{if(!disposed&&key===ledgerReadScopeKey()){editAsset.set(null);trustPrep.set(null);txResult.set(null);errMsg.set(null);busy.set(false);}});}});
  const retire=()=>{++preparationTicket;trustPrep.set(null);busy.set(false);};
  const refreshing=signal(false);
  const refresh=async()=>{if(refreshing())return;const key=ledgerReadScopeKey();refreshing.set(true);try{await refreshHorizon({force:true});}catch{if(!disposed&&key===ledgerReadScopeKey())errMsg.set(t("trustlines.load.errorMessage"));}finally{if(!disposed)refreshing.set(false);}};

  const trustlines = computed(() => {
    const snap = balanceSnapshot();
    if (!snap || !snap.exists) return [];
    return snap.assets.filter((a) => a.identity !== "XLM" && !a.identity.startsWith("LP:"));
  });

  const canRemove = (identity: string): boolean => {
    if (!canSign() || balanceSnapshot()?.fromCache!==false) return false;
    const [code, issuer] = identity.split(":");
    const line = (balanceSnapshot()?.balanceLines ?? []).find(
      (l) => l.asset.kind === "credit" && l.asset.code === code && l.asset.issuer === issuer,
    );
    return line?canRemoveIssuedBalance(line):false;
  };

  const handlePrepare = async (identity: string, kind: "limit" | "remove", limit = "") => {
    const scope=signingReviewContext("manage-assets");if(!scope||busy()||trustPrep()||balanceSnapshot()?.fromCache!==false)return;
    const ticket=++preparationTicket;
    const current=()=>!disposed&&ticket===preparationTicket&&scope===signingReviewContext("manage-assets");
    errMsg.set(null);txResult.set(null);busy.set(true);
    try {
      const res=await prepareTrustlineOp(identity,kind,limit);
      if(!current())return;
      const authorization=bindReviewAuthorization("manage-assets",scope,res.review);
      if(!authorization)throw new Error(t("passphrase.review.expired"));
      editAsset.set(null);trustPrep.set({...res,authorization});
    } catch (error) {if(current())errMsg.set(authorizationErrorText(error,t,"trustline"));}
    finally{if(current())busy.set(false);}
  };
  const showResult=(p:NonNullable<ReturnType<typeof trustPrep>>,res:SubmitResult)=>{
    if(disposed||trustPrep()!==p||signingReviewContext("manage-assets")!==p.authorization.scope)return;
    trustPrep.set(null);txResult.set(res);void refresh();
  };
  const authorization=createTransactionAuthorization({formatError:error=>authorizationErrorText(error,t,"trustline"),route:"manage-assets",retireOnBackground:true,review:trustPrep,setBusy:busy.set,error:errMsg,setError:errMsg.set,retire,
    useBiometrics:async(p,attempt)=>showResult(p,await submitTrustlineWithBiometrics(p.prepId,trustlineSummary(p.review,t),attempt)),
    usePassphrase:async(p,passphrase)=>showResult(p,await submitTrustlineOp(p.prepId,passphrase,trustlineSummary(p.review,t))),
  });
  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("home.manageAssets")}
        onBack={() => {retire();homeStack.pop();}}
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

      <Scroll style={{ flex: 1 }} refreshing={refreshing()} onRefresh={()=>void refresh()}>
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
            account={res().account} status={res().status}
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
      <BottomSheet open={editAsset() !== null} title={t("assets.editLimit")} onClose={() => {++preparationTicket;editAsset.set(null);busy.set(false);}}>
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

      {/* Same review→authorization flow as Send and Claimable. */}
      <BottomSheet sensitive open={trustPrep()!==null} title={t(authorization.sheet.open()?"passphrase.prompt.title":"trustlines.review.title")} onClose={()=>{if(authorization.sheet.open())authorization.sheet.close();else retire();}}>
        <If when={authorization.sheet.open()} else={<If when={trustPrep()}>{p=><View style={{gap:12}}>
          <ReviewDetails title={t("trustlines.review.title")} rows={trustlineReviewRows(p().review,t)}/>
          <If when={errMsg()}>{err=><Text style={{color:appTheme().colors.negative}}>{err()}</Text>}</If>
          <FresnicaButton label={t("passphrase.review.continue")} disabled={!authorization.canConfirm()} onPress={authorization.confirm}/>
          <If when={authorization.canOfferPassphrase()}><FresnicaButton label={t("passphrase.prompt.title")} variant="secondary" onPress={authorization.openPassphrase}/></If>
        </View>}</If>}>
          <TransactionAuthorizationFields {...authorization.sheet}/>
        </If>
      </BottomSheet>
      <AddAssetSheet route="manage-assets" />
    </View>
  );
}
