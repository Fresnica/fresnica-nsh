import {authorizationErrorText} from "../core/transactionErrorPresentation";
import { Text, View, computed, signal, cleanup, effect } from "nsh";
import { bindReviewAuthorization,createTransactionAuthorization,signingReviewContext,TransactionAuthorizationFields } from "./TransactionAuthorization";
import type {ReviewAuthorizationStamp} from "../core/reviewAuthorization";
import {trustlineReviewRows,trustlineSummary} from "../core/trustlinePresentation";
import { t } from "../i18n";
import { addAssetSheetOpen } from "../state/navigation";
import {
  appTheme,
  assetCatalog,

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

export function AddAssetSheet(props:{route?:"home"|"manage-assets"}={}) {
  const route=props.route??"home";
  const query = signal("");
  const code = signal("");
  const issuer = signal("");
  const prep = signal<{ prepId: string; review: TrustlineReview; authorization:ReviewAuthorizationStamp } | null>(null);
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

  let catalogTicket=0, catalogPending=false,preparationTicket=0,disposed=false;
  cleanup(()=>{disposed=true;++catalogTicket;++preparationTicket;});
  let lastScope=ledgerReadScopeKey(),wasOpen=false;
  effect(()=>{const key=ledgerReadScopeKey(),open=addAssetSheetOpen();if(key!==lastScope||(!open&&wasOpen)){lastScope=key;++catalogTicket;++preparationTicket;queueMicrotask(()=>{if(!disposed&&key===ledgerReadScopeKey()){catalogPending=false;prep.set(null);txResult.set(null);errMsg.set(null);busy.set(false);}});}wasOpen=open;});
  const resetAndClose = () => {
    if(catalogPending){++catalogTicket;catalogPending=false;busy.set(false);}
    ++preparationTicket;prep.set(null);busy.set(false);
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
      if(ticket===catalogTicket && ledgerReadScopeKey()===key && addAssetSheetOpen() && !isSupersededLedgerRead(err)) errMsg.set(authorizationErrorText(err,t,"trustline"));
    } finally {
      if(ticket===catalogTicket){catalogPending=false;busy.set(false);}
    }
  };

  const handlePrepare = async (identity: string) => {
    const scope=signingReviewContext(route);if(!scope||busy()||prep()||!addAssetSheetOpen())return;
    const ticket=++preparationTicket;
    const current=()=>!disposed&&ticket===preparationTicket&&scope===signingReviewContext(route)&&addAssetSheetOpen();
    errMsg.set(null);txResult.set(null);busy.set(true);
    try {
      const res=await prepareTrustlineOp(identity,"add","");if(!current())return;
      const authorization=bindReviewAuthorization(route,scope,res.review);
      if(!authorization)throw new Error(t("passphrase.review.expired"));
      prep.set({...res,authorization});
    }catch(error){if(current())errMsg.set(authorizationErrorText(error,t,"trustline"));}finally{if(current())busy.set(false);}
  };
  const showResult=(p:NonNullable<ReturnType<typeof prep>>,res:SubmitResult)=>{
    if(disposed||prep()!==p||!addAssetSheetOpen()||signingReviewContext(route)!==p.authorization.scope)return;
    prep.set(null);txResult.set(res);void refreshHorizon({force:true});
  };
  const authorization=createTransactionAuthorization({formatError:error=>authorizationErrorText(error,t,"trustline"),route,retireOnBackground:true,review:prep,isReviewCurrent:()=>addAssetSheetOpen(),setBusy:busy.set,error:errMsg,setError:errMsg.set,retire:()=>{++preparationTicket;prep.set(null);busy.set(false);},
    useBiometrics:async(p,attempt)=>showResult(p,await submitTrustlineWithBiometrics(p.prepId,trustlineSummary(p.review,t),attempt)),
    usePassphrase:async(p,passphrase)=>showResult(p,await submitTrustlineOp(p.prepId,passphrase,trustlineSummary(p.review,t))),
  });
  return (
    <BottomSheet
      sensitive={true}
      open={addAssetSheetOpen()}
      title={t(authorization.sheet.open()?"passphrase.prompt.title":prep()?"trustlines.review.title":"home.addAsset")}
      onClose={()=>{if(authorization.sheet.open())authorization.sheet.close();else resetAndClose();}}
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

      <If when={txResult()?null:prep()}>
        {p=><If when={authorization.sheet.open()} else={<View style={{gap:12}}>
          <ReviewDetails title={t("trustlines.review.title")} rows={trustlineReviewRows(p().review,t)}/>
          <If when={errMsg()}>{err=><Text style={{color:appTheme().colors.negative}}>{err()}</Text>}</If>
          <FresnicaButton label={t("passphrase.review.continue")} disabled={!authorization.canConfirm()} onPress={authorization.confirm}/>
          <If when={authorization.canOfferPassphrase()}><FresnicaButton label={t("passphrase.prompt.title")} variant="secondary" onPress={authorization.openPassphrase}/></If>
          <FresnicaButton label={t("common.cancel")} variant="secondary" disabled={busy()} onPress={()=>prep.set(null)}/>
        </View>}><TransactionAuthorizationFields {...authorization.sheet}/></If>}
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
