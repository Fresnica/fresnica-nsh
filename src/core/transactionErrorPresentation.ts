import {projectFeatureError} from './ref/featureError';
type T=(key:string)=>string;
export type AuthorizationFeature='trustline'|'market'|'claimable'|'common';
// Original trustline exact error mapping; NSH's vendored Rust still emits a
// few known sentence forms. Convert only documented static prefixes and never
// display arbitrary native exception text (may contain sensitive inputs).
const keys:Readonly<Record<string,string>>={
 'invalid-passcode':'trustlines.error.invalidPassphrase','invalid-passphrase':'trustlines.error.invalidPassphrase',
 'protected-signer-envelope-missing':'trustlines.error.protectedSignerMissing','user-cancel':'trustlines.error.userCancel',
 'system-auth-unavailable':'trustlines.error.systemAuthUnavailable','system-auth-not-enrolled':'trustlines.error.systemAuthNotEnrolled','system-auth-invalidated':'trustlines.error.systemAuthInvalidated','system-auth-failed':'trustlines.error.systemAuthFailed','auth-in-progress':'trustlines.error.authInProgress',
 'err_biometrics_cancelled':'trustlines.error.userCancel','err_biometrics_not_available':'trustlines.error.systemAuthUnavailable','err_biometrics_not_enrolled':'trustlines.error.systemAuthNotEnrolled','err_biometrics_locked_out':'trustlines.error.systemAuthFailed','err_biometrics_permanently_locked_out':'trustlines.error.systemAuthFailed','err_biometrics_timeout':'trustlines.error.timeout',
 timeout:'trustlines.error.timeout','review-expired':'trustlines.error.reviewExpired','invalid-trustline-limit':'trustlines.error.invalidLimit','trustline-limit-below-commitment':'trustlines.error.limitBelowCommitment',
 'trustline-not-found':'trustlines.error.notFound','trustline-already-exists':'trustlines.error.alreadyExists','trustline-issuer-account-inactive':'trustlines.error.issuerInactive','trustline-issuer-cannot-trust-own-asset':'trustlines.error.ownAsset','trustline-source-account-inactive':'trustlines.error.sourceInactive','trustline-remove-nonzero-balance-or-liabilities':'trustlines.error.removeNonzero','invalid-trustline-asset-code':'trustlines.error.invalidAsset','invalid-trustline-asset-issuer':'trustlines.error.invalidAsset','trustline-network-mismatch':'trustlines.error.contextChanged','trustline-requires-classic-account':'trustlines.error.classicOnly','invalid-ledger-reserve-or-fee':'trustlines.error.ledgerData','trustline-insufficient-xlm-for-reserve-and-fee':'trustlines.error.insufficientXlm','trustline-remove-used-by-liquidity-pool':'trustlines.error.liquidityPool','trustline-review-operation-state-changed':'trustlines.error.stateChanged','trustline-review-limit-state-changed':'trustlines.error.stateChanged','trustline-review-authorization-state-changed':'trustlines.error.stateChanged','trustline-review-clawback-state-changed':'trustlines.error.stateChanged','trustline-built-transaction-context-mismatch':'trustlines.error.contextChanged','trustline-review-context-mismatch':'trustlines.error.contextChanged','trustline-review-account-mismatch':'trustlines.error.contextChanged','trustline-review-operation-xdr-mismatch':'trustlines.error.contextChanged','trustline-source-account-mismatch':'trustlines.error.contextChanged','trustline-issuer-account-mismatch':'trustlines.error.contextChanged','invalid-stellar-amount':'trustlines.error.invalidLimit',
};
const marketCodes=new Set(['invalid_request','slippage_out_of_range','pool_not_found','pool_state_unavailable','pool_state_stale','pool_share_trustline_missing','insufficient_pool_shares','receiving_trustline_missing','receiving_capacity_insufficient','withdrawal_too_small','under_minimum','close_requires_full_exit','pool_identity_mismatch','insufficient_fee','insufficient_source','not_authorized','offer_not_found','offer_state_changed','watch_only','unsupported_signer']);
const trustlinePrefixes:ReadonlyArray<readonly[string,string]>=[
 ['An asset issuer cannot create a trustline to its own asset','trustline-issuer-cannot-trust-own-asset'],['Trustline already exists for ','trustline-already-exists'],['Trustline does not exist for ','trustline-not-found'],['Asset issuer account does not exist: ','trustline-issuer-account-inactive'],['Trustline limit cannot be below current balance plus buying liabilities (','trustline-limit-below-commitment'],['Trustline cannot be removed while balance or liabilities are non-zero','trustline-remove-nonzero-balance-or-liabilities'],['Trustline cannot be removed while liquidity pool ','trustline-remove-used-by-liquidity-pool'],['Insufficient XLM for reserve and fee: ','trustline-insufficient-xlm-for-reserve-and-fee'],['Trustline limit must be greater than zero with at most 7 decimal places','invalid-trustline-limit'],
];
export function authorizationErrorText(error:unknown,t:T,feature:AuthorizationFeature='common'):string{
  // NSH native errors may cross the bridge as Error-like objects rather than
  // JavaScript Error instances. Extract only the known message for matching.
  let raw=typeof error==='string'?error:error && typeof error==='object' && 'message' in error && typeof error.message==='string'?error.message:'';
  if(!raw){try{raw=String(error);}catch{/* Unprintable native error. */}}
  // `projectFeatureError` only supplies normalized codes; do not display its
  // built-in English prose. Known already localized values can pass exactly.
  let printable="";
  try{printable=String(error);}catch{/* Unprintable native error. */}
  // NSH wraps native Result<String,String> failures in a runtime exception.
  // Map only the specific vendored static sentence, with surrounding bridge
  // context; never show/log the exception itself.
  const invalidPassphrase=(value:string)=>/(?:^|[\s:])(invalid Fresnica passphrase)(?:$|[\s.)"'])/.test(value);
  if(invalidPassphrase(raw)||invalidPassphrase(printable))return t("trustlines.error.invalidPassphrase");
  let code=projectFeatureError(typeof error==='string'?new Error(error):error,{fallbackMessage:''}).code;
  if(feature==='trustline'&&!code)code=trustlinePrefixes.find(([prefix])=>raw.startsWith(prefix))?.[1];
  const key=code?keys[code]:undefined;if(key)return t(key);
  if(feature==='market'&&code&&marketCodes.has(code))return t('market.error.'+code);
  for(const safe of ['passphrase.review.expired','wallet.errBioDisabled','wallet.errBioCancelled','wallet.errBioNotEnrolled','wallet.errNoWallet','common.mainnetLocked','market.error.offer_state_changed'])if(raw===t(safe))return raw;
  return t(feature==='trustline'?'trustlines.error.generic':feature==='claimable'?'claimable.prepareError':'market.error.general');
}
