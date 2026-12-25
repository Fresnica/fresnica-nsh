import {expect,test} from 'nsh/test';
import {captureSwapQuote,createSwapReviewSnapshot,matchesCapturedSwapQuote,matchesSwapReviewSnapshot,swapReviewRows,swapResultSummary,paymentResultSummary,type SwapQuoteBinding} from './swapReviewPresentation';
import type {CustomTxReview,PaymentReview,SwapQuoteResult} from '../types';
import {formatPublicAddress} from './ref/formatPublicAddress';
const t=(key:string)=>key;
const A='G'+'A'.repeat(55), B='G'+'B'.repeat(55), C='G'+'C'.repeat(55);
const binding:SwapQuoteBinding={scope:'scope',quoteContextKey:'context',walletName:'fixture',sourceAddress:A,network:'testnet',horizonUrl:'https://horizon.example',sourceAsset:'USD:'+B,sourceAmount:'1.25',destAsset:'USD:'+C,slippageBps:100};
const quote=():SwapQuoteResult=>({quoteId:'quote-1',walletName:binding.walletName,sourceAddress:A,network:binding.network,horizonUrl:binding.horizonUrl,sourceAsset:binding.sourceAsset,sourceAmount:binding.sourceAmount,destAsset:binding.destAsset,slippageBps:binding.slippageBps,quotedAtUnixMs:100000,expiresAtUnixMs:130000,quotedAtMonotonicMs:100,quotes:[{destinationAmount:'2.0000000',destMin:'1.9800000',path:['XLM','EUR:'+C]}]});
const native:CustomTxReview={operation:'PathPaymentStrictSend',summary:'Opaque native summary',source:A,network:'testnet',feeXlm:'0.0000100',expiresAtUnixSeconds:129};
const authorization={scope:'scope',expiresAtMs:129000,monotonicDeadline:29100};
test('exact swap quote review preserves source and both issuers, all path legs and amounts without reading native prose',()=>{
 const q=quote();const captured=captureSwapQuote(q,q.quotes[0],binding)!;
 const snapshot=createSwapReviewSnapshot(captured,native,authorization)!;
 expect(snapshot.sourceAddress).toBe(A);expect(snapshot.sourceAmount).toBe('1.25');expect(snapshot.destinationAmount).toBe('2.0000000');expect(snapshot.destMin).toBe('1.9800000');
 const rows=swapReviewRows(snapshot,t).map(row=>row.value);
 expect(rows.includes('USD:'+B+' → XLM → EUR:'+C+' → USD:'+C)).toBe(true);
 expect(rows.includes('1.25 USD:'+B)).toBe(true);expect(rows.includes('2.0000000 USD:'+C)).toBe(true);expect(rows.includes('1.9800000 USD:'+C)).toBe(true);expect(rows.includes('Opaque native summary')).toBe(false);
 expect(matchesSwapReviewSnapshot(snapshot,native,authorization,'context')).toBe(true);
 expect(matchesSwapReviewSnapshot(snapshot,native,authorization,'other-context')).toBe(false);
 q.quotes[0].path[0]='changed';q.quotes[0].destinationAmount='8';q.sourceAmount='99';
 expect(matchesCapturedSwapQuote(captured,q)).toBe(false);expect(snapshot.path).toEqual(['XLM','EUR:'+C]);expect(snapshot.sourceAmount).toBe('1.25');expect(snapshot.destinationAmount).toBe('2.0000000');expect(swapResultSummary(snapshot,t).includes('2.0000000 USD:'+C)).toBe(true);
});
test('swap review rejects mismatched signer, network, endpoint, asset, quoted best route and native envelope expiry',()=>{
 for(const altered of [{sourceAddress:B},{network:'mainnet' as const},{horizonUrl:'https://other.example'},{sourceAsset:'XLM'},{sourceAmount:'7'},{destAsset:'JPY:'+B},{slippageBps:1}]){
  const q={...quote(),...altered};expect(captureSwapQuote(q,q.quotes[0],binding)).toBe(null);
 }
 const q=quote();expect(captureSwapQuote(q,{...q.quotes[0]},binding)).toBe(null);
 const captured=captureSwapQuote(q,q.quotes[0],binding)!;expect(createSwapReviewSnapshot(captured,{...native,source:B},authorization)).toBe(null);expect(createSwapReviewSnapshot(captured,{...native,network:'mainnet'},authorization)).toBe(null);expect(createSwapReviewSnapshot(captured,{...native,operation:'Payment'},authorization)).toBe(null);expect(createSwapReviewSnapshot(captured,{...native,expiresAtUnixSeconds:131},{...authorization,expiresAtMs:131000})).toBe(null);
});
test('Send result uses exact native payment values and localized operation, not native label',()=>{
 const review:PaymentReview={operation:'CreateAccount',walletName:'fixture',source:A,destination:B,amount:'1.0000000',asset:'XLM',network:'testnet',feeXlm:'0.0000100'};
 expect(paymentResultSummary(review,t)).toBe('send.review.createAccount · 1.0000000 XLM · send.review.to: '+formatPublicAddress(B));
 expect(paymentResultSummary({...review,operation:'Payment',asset:'USD:'+C},t)).toBe('send.review.payment · 1.0000000 USD:'+C+' · send.review.to: '+formatPublicAddress(B));
});
