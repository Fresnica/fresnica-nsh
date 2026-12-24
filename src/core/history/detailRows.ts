// Original OperationDetailsScreen domain rows as data; NSH retains its own
// card renderer, translation pack and address interactions.
import type {HistoryEntry,HistoryAsset} from "../ref/historyTypes";
import {claimPredicateSummary} from "../ref/claimPredicateSummary";
type Row=Readonly<{label:string;value:string;identifier?:boolean}>;
type Translate=(key:string,params?:Readonly<Record<string,string|number>>)=>string;
export function historyDetailRows(entry:HistoryEntry,t:Translate,format:(v:string|number,precision?:number)=>string):Row[]{
  const rows:Row[]=[];
  const add=(key:string,value:string|number|undefined,identifier=false)=>{if(value!==undefined&&value!=="")rows.push({label:t(key),value:String(value),identifier});};
  const account=(key:string,value:string|undefined)=>add(key,value,true);
  const asset=(label:string,a:HistoryAsset,issuer="activity.detail.issuer")=>{add(label,a.code);if(a.kind==="credit")account(issuer,a.issuer);};
  const quantity=(label:string,a:HistoryAsset,n:string)=>add(label,format(n,7)+" "+a.code);
  if(entry.recipientMemo)add("contacts.memo",t(`send.memo.type.${entry.recipientMemo.memo.type}`)+": "+entry.recipientMemo.memo.value);
  add("activity.detail.operationType",entry.operationType);
  if(entry.kind!=="payment"&&entry.kind!=="path-payment"&&entry.kind!=="create-account"&&entry.kind!=="change-trust")account("activity.detail.sourceAccount",entry.sourceAccount);
  switch(entry.kind){
    case "payment":case "create-account":case "path-payment":{
      add("activity.detail.direction",t(`activity.detail.${entry.direction}`));
      for(const p of entry.participants)account("activity.detail.participant."+p.role,p.identity);
      if(entry.kind==="payment"){quantity("activity.detail.amount",entry.asset,entry.amount);asset("activity.detail.asset",entry.asset);}
      else if(entry.kind==="create-account")add("activity.detail.startingBalance",format(entry.startingBalance,7)+" XLM");
      else {quantity("activity.detail.actualSent",entry.sourceAsset,entry.sourceAmount);if(entry.sourceAsset.kind==="credit")account("activity.detail.sourceIssuer",entry.sourceAsset.issuer);
        quantity("activity.detail.actualReceived",entry.destinationAsset,entry.destinationAmount);if(entry.destinationAsset.kind==="credit")account("activity.detail.destinationIssuer",entry.destinationAsset.issuer);}
      break;
    }
    case "change-trust":asset("activity.detail.asset",entry.asset);add("activity.detail.limit",format(entry.limit,7));for(const p of entry.participants)account("activity.detail.participant."+p.role,p.identity);break;
    case "trust-authorization":case "trust-flags":
      asset("activity.detail.asset",entry.asset);account("activity.trustControl.trustor",entry.trustor);
      if(entry.kind==="trust-authorization")add("activity.trustControl.authorization",t(`activity.trustControl.authorization.${entry.authorization}`));
      else {add("activity.trustControl.setFlags",entry.setFlags.map(f=>t(`activity.trustControl.flag.${f}`)).join(" / ")||t("activity.trustControl.none"));
        add("activity.trustControl.clearFlags",entry.clearFlags.map(f=>t(`activity.trustControl.flag.${f}`)).join(" / ")||t("activity.trustControl.none"));}
      break;
    case "sponsorship":account("activity.sponsorship.sponsor",entry.sponsor);account("activity.sponsorship.beneficiary",entry.beneficiary);break;
    case "account-control":for(const [key,value] of Object.entries(entry.parameters))add("activity.control.field."+key,Array.isArray(value)?value.join(", ")||t("activity.trustControl.none"):String(value));break;
    case "maintenance":add("activity.maintenance.dataName",entry.dataName);add("activity.maintenance.extendTo",entry.extendTo);add("activity.maintenance.bumpTo",entry.bumpTo);break;
    case "offer":asset("activity.detail.sellingAsset",entry.sellingAsset,"activity.detail.sellingIssuer");asset("activity.detail.buyingAsset",entry.buyingAsset,"activity.detail.buyingIssuer");
      add("activity.detail.orderQuantity",format(entry.amount,7));add("activity.detail.orderPrice",String(entry.price.n)+"/"+entry.price.d);add("activity.detail.offerId",entry.offerId,true);break;
    case "liquidity-pool":add("activity.detail.poolId",entry.poolId,true);for(const r of entry.reserves){quantity(entry.operationType==="liquidity_pool_deposit"?"activity.detail.reserveDeposited":"activity.detail.reserveReceived",r.asset,r.amount);if(r.asset.kind==="credit")account("activity.detail.issuer",r.asset.issuer);}
      add(entry.operationType==="liquidity_pool_deposit"?"activity.detail.sharesReceived":"activity.detail.sharesRedeemed",format(entry.shares,7));break;
    case "claimable-create":quantity("activity.detail.claimableQuantity",entry.asset,entry.amount);asset("activity.detail.asset",entry.asset);account("activity.detail.creator",entry.sourceAccount);add("activity.detail.balanceId",entry.balanceId,true);
      for(const c of entry.claimants){account("activity.detail.claimant",c.destination);add("activity.detail.condition",claimPredicateSummary(c.predicate,t));}break;
    case "claimable-reference":account(entry.operationType==="claim_claimable_balance"?"activity.detail.claimant":"activity.detail.issuer",entry.sourceAccount);add("activity.detail.balanceId",entry.balanceId,true);
      if(entry.asset&&entry.amount!==undefined){quantity(entry.operationType==="claim_claimable_balance"?"activity.detail.claimedQuantity":"activity.detail.removedQuantity",entry.asset,entry.amount);asset("activity.detail.asset",entry.asset);}
      else add("activity.detail.amount",t("activity.detail.amountUnavailable"));break;
    case "clawback":quantity("activity.detail.removedQuantity",entry.asset,entry.amount);asset("activity.detail.asset",entry.asset);account("activity.detail.holder",entry.holder);if(entry.holder!==entry.holderBase)account("activity.detail.holderBase",entry.holderBase);break;
    case "contract":
      add("activity.contract.host",t(entry.hostFunction==="invoke"?"activity.entry.contractInvoke":entry.hostFunction==="create"?"activity.entry.contractCreate":entry.hostFunction==="create-v2"?"activity.entry.contractConstructor":"activity.entry.contractUpload"));account("activity.contract.deployer",entry.deployer);
      if(entry.creationAsset)asset("activity.contract.originAsset",entry.creationAsset);
      account("activity.contract.identity",entry.contractId);add("activity.contract.function",entry.functionName);
      for(const event of entry.events??[]){add("activity.contract.eventType",t(`activity.contract.event.${event.type}`));add("activity.contract.quantity",(event.direction==="incoming"?"+":event.direction==="outgoing"?"−":"")+format(event.amount,7)+" "+event.asset.code);if(event.asset.kind==="credit")account("activity.detail.issuer",event.asset.issuer);account("activity.contract.from",event.from);account("activity.contract.to",event.to);add("activity.contract.routingId",event.destinationMuxedId,true);}
      break;
    case "failed":for(const a of entry.relatedAccounts)account("activity.detail.ownParticipants",a);break;
    case "unsupported":break;
  }
  return rows;
}
export function historyDetailWarnings(entry:HistoryEntry,t:Translate):string[]{
  switch(entry.kind){
    case "failed":return [t("activity.detail.failed")];
    case "unsupported":return [t(entry.reason==="operation-shape"?"activity.detail.warning.unsupportedShape":"activity.detail.warning.unsupportedType")];
    case "offer":return [t("activity.detail.offerExplanation")];
    case "claimable-create":return [t("activity.detail.claimableExplanation")];
    case "clawback":return [t("activity.detail.clawbackWarning")];
    case "trust-authorization":case "trust-flags":return [t("activity.trustControl.explanation")];
    case "sponsorship":return [t("activity.sponsorship.explanation")];
    case "maintenance":return [t(`activity.maintenance.explanation.${entry.operationType}`)];
    case "account-control":return [t(`activity.control.explanation.${entry.operationType}`)];
    case "contract":return [t("activity.contract.limitation"),...(entry.creationOrigin?[t("activity.contract.createdIdUnavailable")]:[]),...(entry.events===undefined?[t("activity.contract.unavailable")]:entry.events.length===0?[t("activity.contract.empty")]:[])];
    default:return [];
  }
}
