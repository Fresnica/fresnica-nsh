// Original AccountAvatarPort owns permission, cancellation, per-consumer
// subscription and bounded memory cache. Native owns actual media transport.
import {Storage,signal} from "nsh";
import {createAccountAvatarPort,type AccountAvatarPort} from "../core/ref/AccountAvatars";
import {createAccountAvatarDiskCache} from "../core/accountAvatarDiskCache";
export interface AvatarBridge {
  setAccountAvatarEnabled(enabled:boolean):boolean;
  fetchAccountAvatar(requestId:string,address:string):Promise<string>;
  cancelAccountAvatarFetch(requestId:string):boolean;
}
export const accountAvatarRevision=signal(0);
let service:AccountAvatarPort|undefined, ownerNetwork="", unsubscribe:()=>void=()=>{};
let bridgeEnabled=false, ownerBridge:AvatarBridge|undefined, seq=0;
export function accountAvatarPort(){accountAvatarRevision();return service;}
export function syncAccountAvatars(input:{network:string;enabled:boolean;readable:boolean;foreground:boolean;available:boolean;bridge:()=>AvatarBridge}){
  const requested=input.available&&input.enabled;
  // The persisted consent flag is checked by the caller; the native transport
  // defaults disabled and cancels all previously registered requests on OFF.
  if(input.available&&(requested!==bridgeEnabled||!ownerBridge)){
    const b=input.bridge();ownerBridge=b;
    try{bridgeEnabled=b.setAccountAvatarEnabled(requested)&&requested;}catch{bridgeEnabled=false;}
  }
  if(!input.available){stopAccountAvatars();return;}
  if(!service||ownerNetwork!==input.network){
    unsubscribe();service?.close();ownerNetwork=input.network;
    const disk=createAccountAvatarDiskCache(Storage,input.network);
    service=createAccountAvatarPort({
      available:true,initialEnabled:bridgeEnabled,diskCache:disk,
      async loadImage(url,signal){
        const address=/^https:\/\/horizon\.stellarcn\.org\/avatar\/v2\/(G[A-Z2-7]{55}|M[A-Z2-7]{68})\?size=256$/.exec(url)?.[1];
        if(!address||signal.aborted||!bridgeEnabled)throw new Error("avatar-unavailable");
        const id="avatar-"+(++seq);
        const b=input.bridge();
        const cancel=()=>{try{b.cancelAccountAvatarFetch(id);}catch{/* owner remains retired */}};
        signal.addEventListener("abort",cancel,{once:true});
        try{
          const uri=await b.fetchAccountAvatar(id,address);
          if(signal.aborted||!bridgeEnabled)throw new Error("avatar-unavailable");
          return uri;
        }finally{signal.removeEventListener("abort",cancel);}
      },
    });
    unsubscribe=service.subscribe(()=>accountAvatarRevision.set(accountAvatarRevision()+1));
    accountAvatarRevision.set(accountAvatarRevision()+1);
  }
  service.setEnabled(bridgeEnabled);
  service.setReadable(input.readable,input.foreground);
}
export function stopAccountAvatars(){
  unsubscribe();unsubscribe=()=>{};service?.close();service=undefined;ownerNetwork="";
  if(ownerBridge){try{ownerBridge.setAccountAvatarEnabled(false);}catch{}}
  ownerBridge=undefined;bridgeEnabled=false;accountAvatarRevision.set(accountAvatarRevision()+1);
}
