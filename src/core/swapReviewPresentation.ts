// Pure projection of the exact Stage1 native quote lease. Original SwapPreviewScreen
// review rows, not a parser for descriptive Rust text. No mutable form state after review.
import type {CustomTxReview,NetworkId,PaymentReview,SwapQuotePath,SwapQuoteResult} from '../types';
import {stroops} from './ref/classicAmounts';
import {swapQuoteRate} from './ref/swapDisplay';
import {formatPublicAddress} from './ref/formatPublicAddress';
import type {ReviewAuthorizationStamp} from './reviewAuthorization';

type T=(key:string)=>string;
export type SwapQuoteBinding=Readonly<{scope:string;quoteContextKey:string;walletName:string;sourceAddress:string;network:NetworkId;horizonUrl:string;sourceAsset:string;sourceAmount:string;destAsset:string;slippageBps:number}>;
type CapturedSwapQuote=Readonly<SwapQuoteBinding&{quoteId:string;quotedAtUnixMs:number;expiresAtUnixMs:number;quotedAtMonotonicMs:number;destinationAmount:string;destMin:string;path:readonly string[];rate:string|undefined}>;
export type SwapReviewSnapshot=Readonly<CapturedSwapQuote&{operation:'PathPaymentStrictSend';feeXlm:string;expiresAtUnixSeconds:number;reviewDeadlineMs:number}>;
const validAmount=(amount:string,zeroAllowed=false)=>{try{const n=stroops(amount);return zeroAllowed?n>=0n:n>0n;}catch{return false;}};
export function captureSwapQuote(q:SwapQuoteResult,best:SwapQuotePath,binding:SwapQuoteBinding):CapturedSwapQuote|null{
  if(!binding.scope||!binding.quoteContextKey||!q.quoteId||q.quotes[0]!==best||q.walletName!==binding.walletName||q.sourceAddress!==binding.sourceAddress||q.network!==binding.network||q.horizonUrl!==binding.horizonUrl||q.sourceAsset!==binding.sourceAsset||q.sourceAmount!==binding.sourceAmount||q.destAsset!==binding.destAsset||q.slippageBps!==binding.slippageBps||q.sourceAsset===q.destAsset||!validAmount(q.sourceAmount)||!validAmount(best.destinationAmount)||!validAmount(best.destMin)||!Number.isInteger(q.slippageBps)||q.slippageBps<0||q.slippageBps>1000||!Number.isSafeInteger(q.quotedAtUnixMs)||!Number.isSafeInteger(q.expiresAtUnixMs)||q.expiresAtUnixMs<=q.quotedAtUnixMs||!Number.isFinite(q.quotedAtMonotonicMs)||!Array.isArray(best.path)||best.path.some(asset=>typeof asset!=='string'||!asset))return null;
  if(stroops(best.destMin)>stroops(best.destinationAmount))return null;
  return Object.freeze({...binding,quoteId:q.quoteId,quotedAtUnixMs:q.quotedAtUnixMs,expiresAtUnixMs:q.expiresAtUnixMs,quotedAtMonotonicMs:q.quotedAtMonotonicMs,destinationAmount:best.destinationAmount,destMin:best.destMin,path:Object.freeze([...best.path]),rate:swapQuoteRate(q.sourceAmount,best.destinationAmount)});
}
export function matchesCapturedSwapQuote(captured:CapturedSwapQuote,q:SwapQuoteResult):boolean{
  const best=q.quotes[0];if(!best)return false;
  const live=captureSwapQuote(q,best,captured);
  return !!live&&live.quoteId===captured.quoteId&&live.quotedAtUnixMs===captured.quotedAtUnixMs&&live.expiresAtUnixMs===captured.expiresAtUnixMs&&live.quotedAtMonotonicMs===captured.quotedAtMonotonicMs&&live.destinationAmount===captured.destinationAmount&&live.destMin===captured.destMin&&live.path.length===captured.path.length&&live.path.every((asset,index)=>asset===captured.path[index]);
}
export function createSwapReviewSnapshot(captured:CapturedSwapQuote,review:CustomTxReview,authorization:ReviewAuthorizationStamp):SwapReviewSnapshot|null{
  const expiresAt=review.expiresAtUnixSeconds;
  if(review.operation!=='PathPaymentStrictSend'||review.source!==captured.sourceAddress||review.network!==captured.network||authorization.scope!==captured.scope||!Number.isSafeInteger(expiresAt)||!expiresAt||authorization.expiresAtMs!==expiresAt*1000||authorization.expiresAtMs>captured.expiresAtUnixMs||!validAmount(review.feeXlm))return null;
  return Object.freeze({...captured,operation:'PathPaymentStrictSend',feeXlm:review.feeXlm,expiresAtUnixSeconds:expiresAt,reviewDeadlineMs:authorization.expiresAtMs});
}
export function matchesSwapReviewSnapshot(snapshot:SwapReviewSnapshot,review:CustomTxReview,authorization:ReviewAuthorizationStamp,quoteContextKey:string):boolean{
  return !!quoteContextKey&&quoteContextKey===snapshot.quoteContextKey&&review.operation===snapshot.operation&&review.network===snapshot.network&&review.source===snapshot.sourceAddress&&review.feeXlm===snapshot.feeXlm&&review.expiresAtUnixSeconds===snapshot.expiresAtUnixSeconds&&authorization.scope===snapshot.scope&&authorization.expiresAtMs===snapshot.reviewDeadlineMs;
}
export function swapReviewRows(snapshot:SwapReviewSnapshot,t:T){
  const srcCode=snapshot.sourceAsset.split(':')[0],dstCode=snapshot.destAsset.split(':')[0];
  return [
    {label:t('swap.preview.sourceAmount'),value:snapshot.sourceAmount+' '+snapshot.sourceAsset},
    {label:t('swap.preview.destinationAmount'),value:snapshot.destinationAmount+' '+snapshot.destAsset},
    {label:t('swap.preview.rate'),value:snapshot.rate?`1 ${srcCode} = ${snapshot.rate} ${dstCode}`:'—'},
    {label:t('swap.preview.minReceive'),value:snapshot.destMin+' '+snapshot.destAsset},
    {label:t('common.networkFee'),value:snapshot.feeXlm+' XLM'},
    {label:t('swap.preview.slippagePercent'),value:(snapshot.slippageBps/100)+'%'},
    {label:t('swap.preview.expires'),value:new Date(snapshot.reviewDeadlineMs).toLocaleString()},
    {label:t('account.network'),value:t(snapshot.network==='mainnet'?'network.mainnetFull':'network.testnetFull')},
    {label:t('swap.preview.mode'),value:t('swap.preview.strict_send')},
    {label:t('swap.preview.account'),value:snapshot.sourceAddress},
    {label:t('swap.preview.path'),value:[snapshot.sourceAsset,...snapshot.path,snapshot.destAsset].join(' → ')},
  ];
}
export function swapResultSummary(snapshot:SwapReviewSnapshot,t:T):string{
  return `${t('swap.result.quotedPay')}: ${snapshot.sourceAmount} ${snapshot.sourceAsset} · ${t('swap.result.quotedReceive')}: ${snapshot.destinationAmount} ${snapshot.destAsset} · ${t('swap.preview.minReceive')}: ${snapshot.destMin} ${snapshot.destAsset}`;
}
export function paymentOperationLabel(operation:string,t:T){
  return t(operation==='CreateAccount'?'send.review.createAccount':operation==='Payment'?'send.review.payment':'activity.detail.operationType');
}
export function paymentResultSummary(review:PaymentReview,t:T){return `${paymentOperationLabel(review.operation,t)} · ${review.amount} ${review.asset} · ${t('send.review.to')}: ${formatPublicAddress(review.destination)}`;}
