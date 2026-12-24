import type {BridgeDecision,DappNotificationResponse} from './ref/freighterSession';

/** Original notification lifecycle: saved connection is eligibility, never saved
 * notification consent. A real native document lease and shared monotonic clock
 * are mandatory; a page-supplied origin, token or time is not a lease. */
export type NotificationDecision=Extract<BridgeDecision,{kind:'notification'}>;
export type NotificationDocumentLease=Readonly<{
  origin:string;
  isCurrent:()=>boolean;
  allowed:()=>boolean;
  reply:(response:DappNotificationResponse)=>void;
}>;
export type NotificationReview=Readonly<NotificationDecision & {origin:string}>;
export type NotificationNativePort=Readonly<{
  now:()=>number;
  show:(origin:string,title:string,body:string,expiresAt:number)=>boolean;
}>;
export function createDappNotificationOwner(deps:{
  native?:NotificationNativePort;
  publish:(review:NotificationReview|null)=>void;
  schedule?:(fn:()=>void,delay:number)=>()=>void;
}){
  let pending:{review:NotificationReview;lease:NotificationDocumentLease;cancelTimer?:()=>void}|undefined;
  const schedule=deps.schedule??((fn,delay)=>{const timer=setTimeout(fn,delay);return()=>clearTimeout(timer);});
  const current=(lease:NotificationDocumentLease)=>{try{return lease.isCurrent();}catch{return false;}};
  const eligible=(lease:NotificationDocumentLease)=>{try{return current(lease)&&lease.allowed();}catch{return false;}};
  const time=()=>{try{const now=deps.native?.now();return typeof now==='number'&&Number.isSafeInteger(now)&&now>=0?now:NaN;}catch{return NaN;}};
  const reply=(lease:NotificationDocumentLease,id:string|number,shown:boolean)=>{
    if(!current(lease))return;
    try{lease.reply({source:'FRESNICA_DAPP_MSG_RESPONSE',messagedId:id,shown});}catch{/* Retired document or unavailable transport. */}
  };
  function settle(item:NonNullable<typeof pending>,approved:boolean){
    if(pending!==item)return;
    pending=undefined;item.cancelTimer?.();deps.publish(null);
    const {review,lease}=item;
    let shown=false;
    if(approved&&eligible(lease)&&time()<review.expiresAt){
      try{shown=deps.native?.show(review.origin,review.title,review.body,review.expiresAt)===true;}catch{/* Delivery unavailable. */}
    }
    reply(lease,review.messageId,shown);
  }
  function arm(item:NonNullable<typeof pending>){
    const remaining=item.review.expiresAt-time();
    if(!(remaining>0)){settle(item,false);return;}
    item.cancelTimer=schedule(()=>{if(pending===item)arm(item);},remaining);
  }
  return {
    receive(decision:NotificationDecision,lease:NotificationDocumentLease|undefined){
      // No native lease: neither delivery nor response can safely target a WebView document.
      if(!lease||!current(lease))return false;
      const now=time();
      if(!deps.native||!eligible(lease)||pending||!Number.isSafeInteger(decision.expiresAt)||!(decision.expiresAt>now)||decision.expiresAt>now+5000){reply(lease,decision.messageId,false);return false;}
      const review=Object.freeze({...decision,origin:lease.origin});
      const item={review,lease};pending=item;deps.publish(review);arm(item);return true;
    },
    answer(review:NotificationReview,approved:boolean){if(pending?.review===review)settle(pending,approved);},
    retire(){const item=pending;pending=undefined;item?.cancelTimer?.();if(item)deps.publish(null);},
  };
}
