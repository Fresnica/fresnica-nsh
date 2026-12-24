/** Durable journal kinds are protocol data, not localized UI summaries. Never
 * infer an amount or result from the old Rust summary prose. */
type T=(key:string)=>string;
export function submissionKindLabel(kind:string,t:T):string{
  switch(kind){
    case 'payment':case 'payment-biometric':return t('activity.entry.payment');
    case 'change_trust':case 'change-trust':case 'trustline-biometric':case 'trustline':return t('activity.entry.trustlineChanged');
    case 'path-payment':case 'path_payment':case 'swap':return t('activity.entry.swap');
    case 'claim-balance':case 'claim_claimable_balance':return t('activity.entry.claimableClaimed');
    case 'lp-withdraw':case 'liquidity_pool_withdraw':return t('activity.entry.poolWithdrawal');
    case 'offer':case 'offer-biometric':return t('market.orderDetails');
    case 'manage_sell_offer':return t('activity.entry.sellOfferChanged');
    case 'manage_buy_offer':return t('activity.entry.buyOfferChanged');
    case 'cancel-offer':return t('activity.entry.offerCancellation');
    case 'fee-bump':return t('activity.feeBumpPrepare');
    case 'sep53-message':case 'sep53-biometric':return t('dapps.sign.msgTitle');
    case 'dapp-auth':return t('dapps.sign.authTitle');
    case 'dapp-xdr':case 'dapp-xdr-biometric':return t('dapps.sign.txTitle');
    default:return t('activity.detail.operationType');
  }
}
export function submissionStatusLabel(status:string,t:T):string{
  switch(status){
    case 'confirmed':case 'successful':return t('activity.detail.status.successful');
    case 'submitted':case 'pending':return t('activity.detail.status.pending');
    case 'unknown':case 'unconfirmed':case 'uncertain':return t('activity.detail.status.unconfirmed');
    case 'rejected':case 'failed':return t('activity.detail.status.rejected');
    case 'signed-local':return t('dapps.browser.noSigning'); // no submission success asserted
    default:return status===t('activity.detail.status.successful')||status===t('activity.detail.status.unconfirmed')||status===t('activity.detail.status.rejected')?status:t('activity.detail.status.unknown');
  }
}
