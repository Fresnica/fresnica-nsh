// NSH adapter of dd4227b7 startRequestDeepLinkIntake / requestDeepLinkRouting.
// One session-only request, exact capture scope, bounded lifetime, explicit payer selection.
import { lifecycle, signal, UrlScheme } from "nsh";
import { WALLET_CONNECT_ENABLED, isWalletConnectUri } from "../core/walletConnectPolicy";
import { t } from "../i18n";
import { activatePrimaryTab, dappsStack, homeStack, settingsStack, navigateToAcceptedRequest } from "./navigation";
import {
  activeHorizonUrl, checkRequestPayer, errorBanner, getBridge, network, selectedWallet,
  selectWallet, sessionLocked, statusBanner, visibleWallets, walletSigningEpoch,
} from "./wallet";
import type { ParsedSep7Uri, WalletSummary } from "../types";

export type RequestBlockedReason = "invalid"|"unsupported"|"network-mismatch"|"no-account"|"account-ineligible"|"lookup-failed";
type CaptureScope = Readonly<{network:string;wallet:string|null;address:string|null;endpoint:string}>;
type Deadline = Readonly<{wall:number;mono:number}>;
type Capture = Readonly<{raw:string;scope:CaptureScope;deadline:Deadline;carrier:"link"|"scan";
  intent?:ParsedSep7Uri;blocked?:RequestBlockedReason;route?:string;pair?:true}>;
type Presented = Readonly<{capture:Capture;epoch:number;id:number}>;
type Selection =
  | Readonly<{kind:"checking"}>
  | Readonly<{kind:"blocked";reason:RequestBlockedReason}>
  | Readonly<{kind:"ready";payers:readonly WalletSummary[];incomplete:boolean}>;
export const pendingRequest = signal<Presented|null>(null);
export const requestSelection = signal<Selection>({kind:"checking"});
export const requestChoosing = signal(false);
export const pendingWcPairUri = signal<string|null>(null);

const ALLOWED_FRESNICA_ROUTES = new Set(["send","receive","swap","dapps","settings","home","activity"]);
const CAPTURE_TTL_MS=60_000;
const MAX_URL=8192;
let queued:Capture|null=null;
let timer:ReturnType<typeof setTimeout>|null=null;
let listenerStop:(()=>void)|null=null;
let serial=0;
let attempt=0;
let selectedForRequest=false;

export function captureScope():CaptureScope {
  const wallet=selectedWallet();
  return {network:network(),wallet:wallet?.name??null,address:wallet?.address??null,endpoint:activeHorizonUrl()};
}
export function sameCaptureScope(a:CaptureScope,b:CaptureScope):boolean {
  return a.network===b.network&&a.wallet===b.wallet&&a.address===b.address&&a.endpoint===b.endpoint;
}
export function validCaptureDeadline(d:Deadline,wall:number,mono:number):boolean {
  return wall<d.wall && mono<d.mono;
}
const liveDeadline=(capture:Capture)=>validCaptureDeadline(capture.deadline,Date.now(),performance.now());
const unlocked=()=>!sessionLocked()&&lifecycle()==="active";
const captureCurrent=(capture:Capture)=>liveDeadline(capture)&&sameCaptureScope(capture.scope,captureScope());
function current(request:Presented):boolean {
  return pendingRequest()===request && unlocked() && captureCurrent(request.capture) && request.epoch===walletSigningEpoch();
}
function clearTimer(){if(timer!==null)clearTimeout(timer);timer=null;}
function retirePresentation(){
  ++attempt;
  pendingRequest.set(null);
  requestChoosing.set(false);
  requestSelection.set({kind:"checking"});
}
export function dismissDeepLinkRequest(){
  retirePresentation();
  queued=null;
  clearTimer();
}
function scheduleExpiry(capture:Capture){
  clearTimer();
  timer=setTimeout(()=>{
    if(queued===capture)queued=null;
    if(pendingRequest()?.capture===capture)retirePresentation();
    timer=null;
  },Math.max(0,Math.min(capture.deadline.wall-Date.now(),capture.deadline.mono-performance.now())));
}
function blockedReason(error:unknown):RequestBlockedReason{
  const msg=String(error);
  return msg.includes("request-network-mismatch")?"network-mismatch":
    msg.includes("request-unsupported")?"unsupported":"invalid";
}
function makeCapture(raw:string,carrier:"link"|"scan"):Capture|null {
  if(!raw || raw.length>MAX_URL || /[\u0000-\u001f\u007f]/.test(raw))return null;
  const scope=captureScope(),deadline={wall:Date.now()+CAPTURE_TTL_MS,mono:performance.now()+CAPTURE_TTL_MS};
  const base={raw,scope,deadline,carrier};
  if(isWalletConnectUri(raw)){
    if(!WALLET_CONNECT_ENABLED)return null;
    // Validate actual pairing URI syntax before retaining secret-bearing URI
    // in memory; never persist/log it.
    try{getBridge().wcParseUri(raw);}catch{return null;}
    return {...base,pair:true};
  }
  if(/^web\+stellar:/i.test(raw)||carrier==="scan"){
    if(/^web\+stellar:tx(?:\?|$)/i.test(raw))return {...base,raw:"",blocked:"unsupported"};
    try{
      const parsed=JSON.parse(getBridge().parseSep7Uri(raw)) as ParsedSep7Uri;
      if(parsed.kind==="address"&&carrier==="scan"){
        return {...base,intent:{kind:"pay",asset:"XLM",network:network(),networkPassphrase:network()==="mainnet"?
          "Public Global Stellar Network ; September 2015":"Test SDF Network ; September 2015",destination:parsed.destination}};
      }
      if(parsed.kind!=="pay")return {...base,raw:"",blocked:"unsupported"};
      if(parsed.network!==scope.network)return {...base,raw:"",blocked:"network-mismatch"};
      return {...base,intent:Object.freeze(parsed)};
    }catch(error){
      // Failed or sensitive raw input must not survive parsing, even while locked.
      return {...base,raw:"",blocked:blockedReason(error)};
    }
  }
  if(raw.toLowerCase().startsWith("fresnica://")){
    const route=raw.slice("fresnica://".length).toLowerCase();
    if(ALLOWED_FRESNICA_ROUTES.has(route))return {...base,route};
  }
  return null;
}

export function showWalletConnectApprovalRoute():void{
  dappsStack.popToRoot();
  activatePrimaryTab("dapps",true);
}
async function resolvePayers(request:Presented){
  const myAttempt=++attempt;
  const live=()=>myAttempt===attempt&&current(request);
  if(!live())return;
  const intent=request.capture.intent;
  if(!intent)return;
  requestSelection.set({kind:"checking"});
  const candidates=visibleWallets().filter(w=>w.network===intent.network&&!w.hidden);
  if(!candidates.length){if(live())requestSelection.set({kind:"blocked",reason:"no-account"});return;}
  const payers:WalletSummary[]=[];
  let incomplete=false;
  // Verbatim original policy: ordered sequential reads, stop when the request
  // retires, classify unavailable RPC separately from ineligible account.
  for(const w of candidates){
    if(!live())return;
    if(!w.protected)continue;
    const result=await checkRequestPayer(w,intent,live).catch(()=>"lookup-failed" as const);
    if(!live())return;
    if(result==="eligible")payers.push(w);
    else if(result==="lookup-failed")incomplete=true;
  }
  if(!live())return;
  requestSelection.set(payers.length?{kind:"ready",payers,incomplete}:{kind:"blocked",reason:incomplete?"lookup-failed":"account-ineligible"});
}
export function retryDeepLinkRequest(){
  const request=pendingRequest();
  if(request&&current(request)&&!requestChoosing())void resolvePayers(request);
}
export async function chooseDeepLinkPayer(payer:WalletSummary){
  const request=pendingRequest(),selection=requestSelection();
  if(!request||!current(request)||selection.kind!=="ready"||requestChoosing()||
    !selection.payers.some(w=>w.name===payer.name&&w.address===payer.address))return;
  const intent=request.capture.intent;
  if(!intent)return;
  const myAttempt=++attempt;
  const live=()=>myAttempt===attempt&&current(request);
  requestChoosing.set(true);
  try{
    const exact=()=>visibleWallets().find(w=>w.name===payer.name&&w.address===payer.address&&w.network===payer.network&&w.protected&&!w.hidden);
    const candidate=exact();
    if(!candidate){if(live())requestSelection.set({kind:"blocked",reason:"account-ineligible"});return;}
    const outcome=await checkRequestPayer(candidate,intent,live).catch(()=>"lookup-failed" as const);
    if(!live())return;
    if(outcome!=="eligible"||!exact()){
      requestSelection.set({kind:"blocked",reason:outcome==="lookup-failed"?outcome:"account-ineligible"});return;
    }
    // Only this explicit click + successful live recheck can change selection.
    // Selecting retires old ledger tickets. The accepted one-shot form payload
    // is bound to the newly selected exact account, never a signing capability.
    selectedForRequest=true;
    try{
      selectWallet(candidate.name);
      if(!unlocked()||network()!==candidate.network||selectedWallet()?.name!==candidate.name||
        selectedWallet()?.address!==candidate.address||!liveDeadline(request.capture))return;
      navigateToAcceptedRequest(intent,candidate,request.capture.deadline,walletSigningEpoch());
      dismissDeepLinkRequest();
    }finally{selectedForRequest=false;}
  }finally{
    if(pendingRequest()===request&&myAttempt===attempt)requestChoosing.set(false);
  }
}
function present(capture:Capture):boolean{
  if(!unlocked()||!captureCurrent(capture))return false;
  queued=null;
  if(capture.pair){
    dismissDeepLinkRequest();pendingWcPairUri.set(capture.raw);showWalletConnectApprovalRoute();return true;
  }
  if(capture.route){
    dismissDeepLinkRequest();
    const path=capture.route;
    if(path==="send"||path==="receive"||path==="swap"){
      if(selectedWallet()){
        activatePrimaryTab("home");
        homeStack.setRoutes(["home",path==="send"?"send-form":path==="receive"?"request":"swap"]);
      }
    }else if(path==="settings"){
      activatePrimaryTab("settings",true);settingsStack.popToRoot();
    }else activatePrimaryTab(path==="home"?"home":path==="activity"?"activity":"dapps",true);
    return true;
  }
  const request={capture,epoch:walletSigningEpoch(),id:++serial};
  pendingRequest.set(request);
  scheduleExpiry(capture);
  if(capture.blocked)requestSelection.set({kind:"blocked",reason:capture.blocked});
  else void resolvePayers(request);
  return true;
}
function handle(rawUrl:string,carrier:"link"|"scan"):boolean{
  const raw=(rawUrl||"").trim();
  if(!raw)return false;
  const existing=pendingRequest();
  if((existing?.capture.raw===raw&&current(existing))||
    (queued?.raw===raw&&captureCurrent(queued)))return true;
  const capture=makeCapture(raw,carrier);
  dismissDeepLinkRequest();
  if(!capture){
    if(unlocked())errorBanner.set(t("deeplink.unsupported"));
    return false;
  }
  if(!unlocked()){
    queued=capture; scheduleExpiry(capture);
    return true;
  }
  return present(capture);
}
export function handleIncomingDeepLink(rawUrl:string):boolean{return handle(rawUrl,"link");}
export function handleScannedRequest(raw:string):boolean{return handle(raw,"scan");}

export function flushQueuedDeepLinks():void{
  if(!unlocked()||!queued)return;
  const capture=queued;queued=null;
  if(captureCurrent(capture))present(capture);
  else clearTimer();
}
export function syncDeepLinkLifecycle():void{
  if(selectedForRequest)return;
  if(queued&&!captureCurrent(queued)){queued=null;clearTimer();}
  const request=pendingRequest();
  if(request&&!current(request)){retirePresentation();clearTimer();}
  flushQueuedDeepLinks();
}
export function initDeepLinkListener():()=>void{
  if(listenerStop)return listenerStop;
  let warm=false;
  const stop=UrlScheme.on("open",ev=>{warm=true;handleIncomingDeepLink(ev.url);});
  // Listen before asking for initial URL: a newer warm delivery wins.
  const initial=UrlScheme.url();
  if(!warm&&initial)handleIncomingDeepLink(initial);
  listenerStop=()=>{
    stop();listenerStop=null;dismissDeepLinkRequest();pendingWcPairUri.set(null);
  };
  return listenerStop;
}
