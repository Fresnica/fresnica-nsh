import {expect,test} from 'nsh/test';
import {authorizationErrorText} from './transactionErrorPresentation';
import {trustlineReviewRows} from './trustlinePresentation';
import {hasStructuredOfferReview,offerReviewRows} from './offerReviewPresentation';
import {submissionKindLabel,submissionStatusLabel} from './activitySubmissionPresentation';
import type {OfferReview,TrustlineReview} from '../types';
const t=(key:string)=>key;
const source='G'+'A'.repeat(55),issuer='G'+'B'.repeat(55);
test('trustline review presents exact source, issuer, limit and translated authorization; removal is zero',()=>{
 const review:TrustlineReview={operation:'add',source,asset:'USD:'+issuer,limit:'1000.0000000',network:'testnet',feeXlm:'0.0000100',expiresAtUnixSeconds:42,authorization:'maintain liabilities only',clawbackEnabled:true};
 const rows=trustlineReviewRows(review,t).map(x=>x.value);
 expect(rows.includes(source)).toBe(true);expect(rows.includes(issuer)).toBe(true);expect(rows.includes('1000.0000000')).toBe(true);
 expect(rows.includes('assets.availability.authorization.maintain-liabilities')).toBe(true);
 expect(trustlineReviewRows({...review,operation:'remove',limit:null},t).map(x=>x.value).includes('trustlines.review.removeLimit')).toBe(true);
});
test('structured native order review shows exact legs, price rational and total; missing details fail closed',()=>{
 const review:OfferReview={action:'create',operation:'buy_offer',summary:'untrusted prose',source,network:'mainnet',expiresAtUnixSeconds:42,feeXlm:'0.0000100',details:{kind:'trade',side:'BUY',base:'USD:'+issuer,counter:'XLM',amount:'1',price:'2',priceN:2,priceD:1,total:'2',trustlineAsset:'USD:'+issuer,trustlineLimit:'1000'}};
 expect(hasStructuredOfferReview(review)).toBe(true);
 const rows=offerReviewRows(review,t).map(x=>x.value);
 expect(rows.includes('USD:'+issuer)).toBe(true);expect(rows.includes('2 (2/1)')).toBe(true);expect(rows.includes('2 XLM')).toBe(true);expect(rows.includes('untrusted prose')).toBe(false);
 expect(hasStructuredOfferReview({...review,details:undefined as never})).toBe(false);
 const cancel:OfferReview={...review,offerId:'9007199254740993',details:{kind:'cancel',selling:'XLM',buying:'USD:'+issuer}};
 expect(offerReviewRows(cancel,t).map(x=>x.value).includes('9007199254740993')).toBe(true);
});
test('authorization localizes known raw codes and native trustline errors without exposing unknown payload',()=>{
 expect(authorizationErrorText(new Error('invalid-passcode'),t)).toBe('trustlines.error.invalidPassphrase');
 expect(authorizationErrorText(new Error('invalid Fresnica passphrase'),t,'market')).toBe('trustlines.error.invalidPassphrase');
 expect(authorizationErrorText({message:'invalid Fresnica passphrase'},t,'market')).toBe('trustlines.error.invalidPassphrase');
 expect(authorizationErrorText('invalid Fresnica passphrase',t,'market')).toBe('trustlines.error.invalidPassphrase');
 expect(authorizationErrorText(new Error('native Result error: invalid Fresnica passphrase'),t,'market')).toBe('trustlines.error.invalidPassphrase');
 expect(authorizationErrorText({code:'ERR_BIOMETRICS_CANCELLED'},t)).toBe('trustlines.error.userCancel');
 expect(authorizationErrorText(new Error('Trustline cannot be removed while balance or liabilities are non-zero'),t,'trustline')).toBe('trustlines.error.removeNonzero');
 expect(authorizationErrorText(new Error('offer_state_changed'),t,'market')).toBe('market.error.offer_state_changed');
 expect(authorizationErrorText(new Error('opaque private data'),t,'claimable')).toBe('claimable.prepareError');
});
test('journal display never labels generic order as sell or local signature as submitted',()=>{
 expect(submissionKindLabel('offer',t)).toBe('market.orderDetails');
 expect(submissionStatusLabel('signed-local',t)).toBe('dapps.browser.noSigning');
 expect(submissionStatusLabel('unknown',t)).toBe('activity.detail.status.unconfirmed');
});
