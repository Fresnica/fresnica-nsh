import type {TrustlineReview} from '../types';
type T=(key:string,args?:Record<string,string|number>)=>string;
export function trustlineActionLabel(operation:string,t:T){
  return t(operation==='add'?'trustlines.review.action.add':operation==='limit'?'trustlines.review.action.setLimit':operation==='remove'?'trustlines.review.action.remove':'activity.detail.status.unknown');
}
export function trustlineReviewRows(review:TrustlineReview,t:T){
  const [code,issuer]=review.asset.split(':');
  return [
    {label:t('common.action'),value:trustlineActionLabel(review.operation,t)},
    {label:t('send.asset'),value:code},
    ...(issuer?[{label:t('trustlines.add.issuer'),value:issuer}]:[]),
    {label:t('trustlines.review.source'),value:review.source},
    {label:t('trustlines.review.resultingLimit'),value:review.operation==='remove'?t('trustlines.review.removeLimit'):review.limit??'—'},
    {label:t('common.fee'),value:review.feeXlm+' XLM'},
    {label:t('account.network'),value:t(review.network==='mainnet'?'network.mainnetFull':'network.testnetFull')},
    ...(review.authorization?[{label:t('trustlines.review.expectedAuthorization'),value:t('assets.availability.authorization.'+(review.authorization==='full'?'authorized':review.authorization==='maintain liabilities only'?'maintain-liabilities':review.authorization==='unauthorized'?'unauthorized':'unknown'))}]:[]),
    ...(typeof review.clawbackEnabled==='boolean'?[{label:t('trustlines.review.expectedClawback'),value:t(review.clawbackEnabled?'common.yes':'common.no')}]:[]),
  ];
}
export function trustlineSummary(review:TrustlineReview,t:T){return trustlineActionLabel(review.operation,t)+' '+review.asset.split(':')[0];}
