import {authorizationErrorText} from "../core/transactionErrorPresentation";
// RN original dd4227b7: ClaimableScreen uses 30-second live predicate clock,
// strict claimant + current by-id review, scoped snapshot, risk groups, and
// review -> separate authorization -> exact submission outcome.
import { Scroll, Text, View, computed, effect, signal, lifecycle, cleanup, Clipboard } from "nsh";
import { t, tFmt } from "../i18n";
import { claimableTiming } from "../core/ref/claimableTiming";
import { claimPredicateSummary } from "../core/ref/claimPredicateSummary";
import { assetKey } from "../core/ref/classicAmounts";
import type { StellarPaymentAsset } from "../core/ref/stellarTypes";
import type { HistoryClaimPredicate } from "../core/ref/historyTypes";
import { claimableDisplay, isFreshClaimable, sameClaimable } from "../core/marketClaimableView";
import type { ReviewAuthorizationStamp } from "../core/reviewAuthorization";
import { activeTab, homeStack } from "../state/navigation";
import {
  appTheme, claimableBalances, claimableReadState, fetchClaimableBalanceById,
  fetchClaimableBalances, ledgerReadScopeKey, isSupersededLedgerRead,
  formatDisplayAmount, prepareClaimBalanceOp, selectedWallet, shortAddress,
  submitCustomTxOp, submitCustomTxWithBiometrics, refreshHorizon,
  getClaimableSpam, setClaimableSpam, submissionJournalRows, statusBanner,
} from "../state/wallet";
import type { ClaimableBalanceRecord, CustomTxReview, SubmitResult } from "../types";
import {
  BottomSheet, FresnicaButton, GroupedCard, IconButton, ListRow, ReviewDetails,
  StateView, SubpageHeader, TransactionResult, FresnicaCard,
} from "../ui/components";
import {
  bindReviewAuthorization, createTransactionAuthorization, signingReviewContext,
  TransactionAuthorizationFields,
} from "../ui/TransactionAuthorization";

type DisplayRow=ReturnType<typeof claimableDisplay>[number];
function statusText(item:DisplayRow):string{
  return t(item.availability==="claimable"?"claimable.ready":item.availability==="locked"?"claimable.locked":
    item.availability==="unknown"?"claimable.unknown":"claimable.unclaimable");
}
function timingText(item:DisplayRow):string|undefined{
  const timing=claimableTiming(item.predicate,item.availability==="locked"?item.nextAt:undefined);
  if(!timing)return;
  const time=new Date(timing.timestampMs).toISOString().replace("T"," ").replace(".000Z"," UTC");
  return t(timing.kind==="estimated-start"?"claimable.nextEligibleAt":timing.kind==="cutoff"?"claimable.claimBefore":"claimable.startsAt",{time});
}
function conditionText(item:DisplayRow):string{
  if(!item.predicate||typeof item.predicate!=="object"||Array.isArray(item.predicate))return "";
  try{return claimPredicateSummary(item.predicate as HistoryClaimPredicate,tFmt);}catch{return "";}
}
const identity=(row:DisplayRow)=>assetKey(row.asset as StellarPaymentAsset);

export function ClaimableScreen(props:{now?:()=>number}={}){
  const now=props.now??Date.now;
  const loading=signal(false), preparing=signal(false), authorizing=signal(false);
  const error=signal<string|null>(null);
  const operationError=signal<string|null>(null);
  const clock=signal(now()), selectedId=signal<string|null>(null);
  const spamOpen=signal(false), spamCount=signal(20), riskRevision=signal(0);
  const review=signal<{
    prepId:string;review:CustomTxReview;authorization:ReviewAuthorizationStamp;
    baseline:ClaimableBalanceRecord;
  }|null>(null);
  const result=signal<SubmitResult|null>(null);
  const recovered=computed(()=>{
    const res=result();
    if(!res)return;
    return submissionJournalRows().find(row=>row.tx_hash===res.hash&&row.network===res.network&&row.account===selectedWallet()?.address);
  });
  let disposed=false,loadTicket=0,prepareTicket=0,lastScope="";
  const active=()=>activeTab()==="home"&&homeStack.routes().at(-1)==="claimables"&&lifecycle()==="active";
  const currentRows=computed(()=>{
    riskRevision(); const source=selectedWallet()?.address;
    return source?claimableDisplay(claimableBalances(),source,clock(),()=>false,getClaimableSpam):[];
  });
  const selected=computed(()=>currentRows().find(row=>row.id===selectedId())??null);
  const fresh=()=>isFreshClaimable(claimableReadState(),clock());
  const eligible=(item:DisplayRow|null)=>!!item&&item.availability==="claimable"&&item.risk!=="SPAM"&&fresh();
  const canSign=()=>!!signingReviewContext("claimables");
  const canClaim=()=>eligible(selected())&&active()&&canSign()&&!loading()&&!preparing();
  const loadList=async()=>{
    const ticket=++loadTicket,key=ledgerReadScopeKey();
    if(!key)return;
    loading.set(true);error.set(null);
    try{await fetchClaimableBalances();}
    catch(err){if(!disposed&&ticket===loadTicket&&key===ledgerReadScopeKey()&&!isSupersededLedgerRead(err))error.set(t("claimable.loadError"));}
    finally{if(!disposed&&ticket===loadTicket&&key===ledgerReadScopeKey())loading.set(false);}
  };
  function closeDetails(){
    prepareTicket++;selectedId.set(null);review.set(null);preparing.set(false);operationError.set(null);
  }
  effect(()=>{
    const key=ledgerReadScopeKey();
    if(key===lastScope)return;
    lastScope=key;loadTicket++;prepareTicket++;
    queueMicrotask(()=>{
      if(disposed||key!==ledgerReadScopeKey())return;
      closeDetails();result.set(null);loading.set(false);error.set(null);spamOpen.set(false);spamCount.set(20);
      if(key)void loadList();
    });
  });
  effect(()=>{
    if(!active())return;
    queueMicrotask(()=>{if(!disposed&&active())clock.set(now());});
    const timer=setInterval(()=>clock.set(now()),30_000);
    return ()=>clearInterval(timer);
  });
  cleanup(()=>{disposed=true;loadTicket++;prepareTicket++;});

  const viewDetails=(id:string)=>{closeDetails();selectedId.set(id);};
  async function prepare(){
    const item=selected(),scope=signingReviewContext("claimables"),key=ledgerReadScopeKey();
    if(!item||!scope||!canClaim())return;
    const baseline=claimableBalances().find(row=>row.id===item.id);
    if(!baseline)return;
    const ticket=++prepareTicket;
    const current=()=>!disposed&&ticket===prepareTicket&&scope===signingReviewContext("claimables")&&key===ledgerReadScopeKey()&&selectedId()===item.id;
    preparing.set(true);operationError.set(null);
    try{
      const live=await fetchClaimableBalanceById(item.id);
      if(!current())return;
      if(!live||!sameClaimable(live,baseline))throw new Error(t("claimable.prepareError"));
      const check=claimableDisplay([live],baseline.claimant!,Date.now(),()=>false,getClaimableSpam)[0];
      if(!check||check.availability!=="claimable"||check.risk==="SPAM")throw new Error(t("claimable.prepareError"));
      const prepared=await prepareClaimBalanceOp(item.id);
      if(!current())return;
      const native=prepared.review;
      // The exact, bound live row is shown; do not authorize a changed amount,
      // asset, predicate, claimant or identity between the two native reads.
      if(native.id!==live.id || native.source!==live.claimant || native.amount!==live.amount || native.asset!==live.asset ||
        !sameClaimable({...live,predicate:native.predicate,sponsor:native.sponsor},live))
        throw new Error(t("claimable.prepareError"));
      const authorization=bindReviewAuthorization("claimables",scope,native);
      if(!authorization)throw new Error(t("passphrase.review.expired"));
      review.set({...prepared,authorization,baseline:live});
    }catch(err){if(current())operationError.set(authorizationErrorText(err,t,"claimable"));}
    finally{if(current())preparing.set(false);}
  }
  function currentReview(prep:NonNullable<ReturnType<typeof review>>){
    const current=claimableBalances().find(row=>row.id===prep.baseline.id);
    const display=currentRows().find(row=>row.id===prep.baseline.id);
    return selectedId()===prep.baseline.id&&sameClaimable(current,prep.baseline)&&eligible(display??null);
  }
  function showResult(prep:NonNullable<ReturnType<typeof review>>,res:SubmitResult){
    if(disposed||review()!==prep||signingReviewContext("claimables")!==prep.authorization.scope)return;
    closeDetails();result.set(res);
    void loadList();
  }
  const authorization=createTransactionAuthorization({formatError:error=>authorizationErrorText(error,t,"claimable"),
    route:"claimables",retireOnBackground:true,review,isReviewCurrent:currentReview,
    setBusy:authorizing.set,error:operationError,setError:operationError.set,
    retire:()=>review.set(null),
    useBiometrics:async(prep,attempt)=>showResult(prep,await submitCustomTxWithBiometrics(prep.prepId,"claim-balance",prep.review.summary,attempt)),
    usePassphrase:async(prep,passphrase)=>showResult(prep,await submitCustomTxOp(prep.prepId,passphrase,"claim-balance",prep.review.summary)),
  });
  function markSpam(item:DisplayRow,spam:boolean){
    if(!active()||selected()?.id!==item.id)return;
    try{setClaimableSpam(item.id,spam);riskRevision.set(riskRevision()+1);closeDetails();}
    catch{operationError.set(t("claimable.error"));}
  }
  const safe=()=>currentRows().filter(row=>row.risk==="SAFE");
  const suspect=()=>currentRows().filter(row=>row.risk==="SUSPECT");
  const spam=()=>currentRows().filter(row=>row.risk==="SPAM");
  function renderRow(row:()=>DisplayRow){
    const detail=()=>{const item=row();const issuer=item.asset.kind==="credit"?shortAddress(item.asset.issuer):t("claimable.nativeIssuer");
      return [issuer,statusText(item),timingText(item)].filter(Boolean).join(" · ");};
    return <ListRow title={formatDisplayAmount(row().amount)+" "+row().asset.code} subtitle={detail()}
      navigation={true} onPress={()=>viewDetails(row().id)}/>;
  }

  return <View style={{flex:1,backgroundColor:appTheme().colors.background}}>
    <SubpageHeader title={t("claimable.title")} onBack={()=>homeStack.pop()} trailing={
      <IconButton icon="refreshCw" accessibilityLabel={t("claimable.refresh")} disabled={loading()} onPress={()=>void loadList()}/>
    }/>
    <Scroll style={{flex:1}} refreshing={loading()} onRefresh={()=>void loadList()}>
      <View style={{padding:16,paddingBottom:28,gap:14}}>
        <If when={!fresh()&&claimableBalances().length>0}>
          <Text style={{fontSize:12,color:appTheme().colors.negative}}>{t("claimable.stale")}</Text>
        </If>
        <If when={claimableReadState().status==="failed"||!!error()&&claimableReadState().status!=="fresh"}>
          <Text style={{fontSize:12,color:appTheme().colors.negative}}>{error()??t("claimable.loadError")}</Text>
        </If>
        <If when={result()}>{res=><View style={{gap:10}}>
          <If when={recovered()?.state==="rejected"} else={
            <TransactionResult title={t("claimable.result.submitted")} hash={res().hash}
              status={recovered()?.state==="confirmed"?undefined:res().status}
              subtitle={res().status==="uncertain"&&recovered()?.state!=="confirmed"?t("claimable.resultAdvice"):undefined}
              ledger={recovered()?.ledger??res().ledger} network={res().network} onDone={()=>result.set(null)}/>
          }>
            <FresnicaCard>
              <ReviewDetails title={t("claimable.result.rejected")} rows={[{label:t("claimable.hash"),value:res().hash}]}/>
              <FresnicaButton label={t("common.copyHash")} variant="secondary" onPress={()=>{void Clipboard.writeText(res().hash);statusBanner.set(t("common.copiedHash"));}}/>
              <FresnicaButton label={t("claimable.done")} onPress={()=>result.set(null)}/>
            </FresnicaCard>
          </If>
          <If when={res().status==="uncertain"&&recovered()?.state!=="confirmed"&&recovered()?.state!=="rejected"}>
            <FresnicaButton label={t("claimable.checkStatus")} variant="secondary" onPress={()=>void refreshHorizon({force:true})}/>
          </If>
        </View>}</If>
        <If when={currentRows().length===0}>
          <StateView icon="clock" title={loading()||claimableReadState().status==="loading"?t("claimable.loading"):
            fresh()?t("claimable.empty"):t("claimable.loadError")} message={fresh()?t("claimable.emptyDesc"):t("claimable.stale")}/>
        </If>
        <If when={safe().length>0}>
          <GroupedCard><Each of={safe()} key={row=>row.id}>{row=>renderRow(row)}</Each></GroupedCard>
        </If>
        <If when={suspect().length>0}>
          <Text style={{fontSize:13,fontWeight:"600",color:appTheme().colors.textSecondary}}>{t("claimable.suspect")+" ("+suspect().length+")"}</Text>
          <GroupedCard><Each of={suspect()} key={row=>row.id}>{row=>renderRow(row)}</Each></GroupedCard>
        </If>
        <If when={spam().length>0}>
          <FresnicaButton label={t("claimable.spam")+" ("+spam().length+")"} variant="secondary" onPress={()=>spamOpen.set(!spamOpen())}/>
          <If when={spamOpen()}>
            <GroupedCard><Each of={spam().slice(0,spamCount())} key={row=>row.id}>{row=>renderRow(row)}</Each></GroupedCard>
            <If when={spamCount()<spam().length}>
              <FresnicaButton label={t("claimable.viewMore")} variant="secondary" onPress={()=>spamCount.set(spamCount()+20)}/>
            </If>
          </If>
        </If>
      </View>
    </Scroll>
    <BottomSheet sensitive={true} open={selectedId()!==null}
      title={t(authorization.sheet.open()?"passphrase.prompt.title":review()?"claimable.review":"claimable.details")}
      onClose={()=>{if(authorization.sheet.open())authorization.sheet.close();else if(!authorizing())closeDetails();}}>
      <If when={authorization.sheet.open()} else={
      <If when={selected()} else={<Text style={{color:appTheme().colors.negative}}>{t("claimable.prepareError")}</Text>}>
        {row=><View style={{gap:12}}>
          <ReviewDetails title={t(review()?"claimable.review":"claimable.summaryTitle")} rows={[
            {label:t("common.amount"),value:formatDisplayAmount(row().amount)+" "+identity(row())},
            {label:t("claimable.status"),value:statusText(row())},
            {label:t("claimable.risk"),value:t(`claimable.risk.${row().risk}`)},
            ...(conditionText(row())?[{label:t("claimable.condition"),value:conditionText(row())}]:[]),
            ...(timingText(row())?[{label:t("claimable.timing"),value:timingText(row())!}]:[]),
            {label:t("claimable.balanceId"),value:row().id},
            {label:t("claimable.sponsor"),value:row().sponsor||"—"},
            ...(review()?[{label:t("claimable.source"),value:review()!.review.source??"—"},
              {label:t("common.feeXlm"),value:review()!.review.feeXlm},
              {label:t("account.network"),value:review()!.review.network},
              {label:t("send.review.expires"),value:new Date(review()!.authorization.expiresAtMs).toLocaleString()}]:[]),
          ]}/>
          <If when={row().risk!=="SAFE"}><Text style={{color:appTheme().colors.negative,fontSize:12}}>{t("claimable.caution")}</Text></If>
          <If when={!fresh()}><Text style={{color:appTheme().colors.negative,fontSize:12}}>{t("claimable.stale")}</Text></If>
          <If when={row().availability==="unknown"}><Text style={{color:appTheme().colors.negative,fontSize:12}}>{t("claimable.unknownReason")}</Text></If>
          <If when={!canSign()}><Text style={{color:appTheme().colors.textSecondary,fontSize:12}}>{t("claimable.readOnly")}</Text></If>
          <If when={operationError()}>{msg=><Text style={{color:appTheme().colors.negative,fontSize:12}}>{msg()}</Text>}</If>
          <If when={review()} else={<View style={{gap:8}}>
            <FresnicaButton label={t(preparing()?"claimable.preparing":"claimable.claim")} disabled={!canClaim()} onPress={()=>void prepare()}/>
            <If when={row().risk==="SUSPECT"||row().risk==="SPAM"}>
              <FresnicaButton label={t(row().risk==="SPAM"?"claimable.restore":"claimable.markSpam")} variant="secondary"
                disabled={preparing()} onPress={()=>markSpam(row(),row().risk!=="SPAM")}/>
            </If>
          </View>}>
            <View style={{gap:8}}>
              <FresnicaButton label={t("passphrase.review.continue")} disabled={authorizing()||!authorization.canConfirm()} onPress={authorization.confirm}/>
              <If when={authorization.canOfferPassphrase()}>
                <FresnicaButton label={t("session.usePassphrase")} variant="secondary" onPress={authorization.openPassphrase}/>
              </If>
            </View>
          </If>
        </View>}
      </If>
      }>
        <TransactionAuthorizationFields {...authorization.sheet}/>
      </If>
    </BottomSheet>
  </View>;
}
