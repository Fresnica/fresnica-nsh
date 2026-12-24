import type {BridgeResponse,DappNotificationResponse} from './ref/freighterSession';
import type {NotificationNativePort} from './dappNotificationOwner';

/** Future native runtime adapter. Only a source-origin/main-frame/document-bound
 * native callback can create this lease. Page-provided tokens or current URL
 * are never accepted. Replies must use the originating native reply handle. */
export type TrustedDappMessage=Readonly<{
  raw:string;
  origin:string;
  deadlineMonotonicMs:number;
  isCurrent:()=>boolean;
  reply:(result:BridgeResponse|DappNotificationResponse)=>void;
}>;
export type NativeTrustedDappTransport=Readonly<{
  verifyNativeEvent:(event:unknown)=>TrustedDappMessage|undefined;
  notification?:NotificationNativePort;
}>;
/** 0.10.1 on Android/iOS only forwards {data}; no trustworthy native callback
 * or document-bound response exists. Upgrade explicitly after upstream proof. */
export function getNativeTrustedDappTransport():NativeTrustedDappTransport|undefined{return undefined;}
export function readTrustedDappMessage(port:NativeTrustedDappTransport|undefined,event:unknown,origin:string,now=performance.now()):TrustedDappMessage|undefined{
  try{
    const message=port?.verifyNativeEvent(event);
    if(!message||message.origin!==origin||!message.isCurrent()||!Number.isFinite(message.deadlineMonotonicMs)||message.deadlineMonotonicMs<=now)return undefined;
    return message;
  }catch{return undefined;}
}
export function replyTrustedDappMessage(message:TrustedDappMessage|undefined,response:BridgeResponse|DappNotificationResponse,now=performance.now()):boolean{
  try{if(!message||!message.isCurrent()||message.deadlineMonotonicMs<=now)return false;message.reply(response);return true;}catch{return false;}
}
