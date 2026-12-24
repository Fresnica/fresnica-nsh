import type {OfferReview} from '../types';
type T=(key:string)=>string;
export function hasStructuredOfferReview(review:OfferReview):boolean{
  const d=review.details;
  if(!d)return false;
  if(d.kind==='cancel')return typeof d.selling==='string'&&Boolean(d.selling)&&typeof d.buying==='string'&&Boolean(d.buying)&&typeof review.offerId==='string'&&/^[0-9]+$/.test(review.offerId);
  return d.kind==='trade'&&(d.side==='BUY'||d.side==='SELL')&&[d.base,d.counter,d.amount,d.price,d.total].every(v=>typeof v==='string'&&Boolean(v))&&Number.isInteger(d.priceN)&&d.priceN>0&&Number.isInteger(d.priceD)&&d.priceD>0;
}
export function offerReviewSummary(review:OfferReview,t:T){
  const d=review.details;if(!hasStructuredOfferReview(review))return t('market.orderDetails');
  return d.kind==='cancel'?t('market.cancelOffer')+' #'+review.offerId:t(d.side==='BUY'?'market.buy':'market.sell')+' '+d.amount+' '+d.base;
}
export function offerReviewRows(review:OfferReview,t:T){
  if(!hasStructuredOfferReview(review))return [{label:t('common.action'),value:t('activity.detail.status.unknown')}];
  const d=review.details;
  return [
    {label:t('common.action'),value:d.kind==='cancel'?t('market.cancelOffer'):t(d.side==='BUY'?'market.buy':'market.sell')},
    {label:t('trustlines.review.source'),value:review.source},
    ...(d.kind==='cancel'?[{label:t('market.offerId'),value:review.offerId!},{label:t('market.selling'),value:d.selling},{label:t('market.buying'),value:d.buying}]:[
      {label:t(d.side==='BUY'?'market.buying':'market.selling'),value:d.base},
      {label:t(d.side==='BUY'?'market.selling':'market.buying'),value:d.counter},
      {label:t('market.amount'),value:d.amount},
      {label:t('market.price'),value:d.price+' ('+d.priceN+'/'+d.priceD+')'},
      {label:t(d.side==='BUY'?'market.limitTotalPay':'market.limitTotalReceive'),value:d.total+' '+d.counter},
      ...(d.trustlineAsset?[{label:t('trustlines.review.action.add'),value:d.trustlineAsset},...(d.trustlineLimit?[{label:t('trustlines.review.resultingLimit'),value:d.trustlineLimit}]:[])]:[]),
    ]),
  ];
}
