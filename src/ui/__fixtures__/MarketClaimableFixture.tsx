import { Text, View, effect, cleanup, lifecycle, network as systemNetwork, mount, signal } from "nsh";
import { FresnicaButton } from "../components";
import { MarketsScreen } from "../../screens/MarketsScreen";
import { ClaimableScreen } from "../../screens/ClaimableScreen";
import { homeStack,activeTab } from "../../state/navigation";
import {
  addWatchOnlyWallet,appLocked,selectWallet,installHeadlessLedgerTransport,
  stopLedgerReadLifecycle,syncLedgerReadLifecycle,networkConfig,claimableReadState,
  openOffersReadState,ledgerReadScopeKey,type LedgerReadTransport,
} from "../../state/wallet";
import type { OpenOfferRecord, ClaimableBalanceRecord } from "../../types";
const A="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const B="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const USD="USD:"+B;
function Fixture(){
  const route=signal<"home"|"markets"|"claimables">("home");
  const fail=signal(false);
  let ready=false,serial=0;
  const streams=new Map<string,Array<object>>();
  let wallOffset=0;
  const fixtureNow=()=>Date.now()+wallOffset;
  let claimStart=Math.floor(fixtureNow()/1000)+20;
  const addr=(wallet:string)=>wallet==="Market A"?A:B;
  const rows=(wallet:string):OpenOfferRecord[]=>[
    {offerId:"11",seller:addr(wallet),selling:"XLM",buying:USD,amount:"10",price:"0.5",price_n:1,price_d:2},
    {offerId:"22",seller:addr(wallet),selling:USD,buying:"XLM",amount:"20",price:"2",price_n:2,price_d:1},
  ];
  const claims=(wallet:string):ClaimableBalanceRecord[]=>[{id:"00000000"+"a".repeat(64),asset:"XLM",amount:"1",
    sponsor:wallet==="Market A"?B:A,claimant:addr(wallet),claimantsCount:2,
    predicate:{not:{abs_before:String(claimStart)}},risk:"SAFE",riskFlags:[]}];
  const success=(value:object)=>JSON.stringify({ok:true,...value});
  // A synthetic local read-only bridge. There is no signing/POST surface.
  const transport={
    async probeLedgerNode(net:string){return success({networkPassphrase:net==="mainnet"?"Public Global Stellar Network ; September 2015":"Test SDF Network ; September 2015"});},
    async latestAccountEffect(){return success({exists:true,token:"1"});},
    async confirmMissingAccount(){return success({missing:false});},
    startAccountEffects(){const id=String(++serial);streams.set(id,[{kind:"open"}]);return id;},
    drainAccountEffects(id:string){const active=streams.has(id),events=streams.get(id)??[];if(active)streams.set(id,[]);return JSON.stringify({events,active});},
    stopAccountEffects(id:string){return streams.delete(id);},
    retireLedgerReads(){streams.clear();return true;},
    listSubmissionJournal(){return "[]";},listPendingTransactions(){return "[]";},
    async reconcilePendingTransaction(){throw new Error("fixture has no journal");},
    getCachedWalletState(){return JSON.stringify({balances:null,history:null,cachedAtMs:null});},
    getCachedClaimableBalances(){return "null";},getCachedOpenOffers(){return "null";},
    async fetchBalances(){return JSON.stringify({exists:true,fromCache:false,fetchedAtMs:Date.now(),lastModifiedLedger:10,sequence:"1",subentryCount:0,
      xlmBalance:"10",assets:[{identity:"XLM",balance:"10"}],primaryEndpoint:networkConfig()?.horizonUrl,servedEndpoint:networkConfig()?.horizonUrl});},
    async fetchHistory(){return JSON.stringify({exists:true,operations:[],fromCache:false,fetchedAtMs:Date.now()});},
    async fetchOpenOffers(_net:string,wallet:string){if(fail())throw new Error("node-read-request");return JSON.stringify(rows(wallet));},
    async fetchClaimableBalances(_net:string,wallet:string){if(fail())throw new Error("node-read-request");return JSON.stringify(claims(wallet));},
    async fetchClaimableBalanceById(_net:string,wallet:string,id:string){return JSON.stringify(claims(wallet).find(row=>row.id===id)??null);},
    async fetchLiquidityPools(){return "[]";},async fetchAssetCatalog(){return JSON.stringify({entries:[]});},
    async fetchOrderBook(){return "{}";},async fetchPairTrades(){return "{}";},async refreshContractToken(){return "{}";},
  } as unknown as LedgerReadTransport;
  function start(next:"markets"|"claimables"){
    if(!ready){
      addWatchOnlyWallet(A,"Market A");addWatchOnlyWallet(B,"Market B");selectWallet("Market A");
      claimStart=Math.floor(fixtureNow()/1000)+20;ready=true;installHeadlessLedgerTransport(transport);
    }
    activeTab.set("home");homeStack.push(next);route.set(next);
  }
  effect(()=>{lifecycle();systemNetwork();appLocked();queueMicrotask(()=>{if(ready)syncLedgerReadLifecycle();});});
  cleanup(stopLedgerReadLifecycle);
  return <View style={{flex:1}}>
    <Text>{"Offer read "+openOffersReadState().status}</Text><Text>{"Claim read "+claimableReadState().status}</Text>
    <Text>{ledgerReadScopeKey()}</Text>
    <FresnicaButton label="Advance wall clock" onPress={()=>{wallOffset+=30_000;}}/>
    <FresnicaButton label="Fail next read" onPress={()=>fail.set(true)}/>
    <If when={route()==="home"}>
      <FresnicaButton label="Open markets" onPress={()=>start("markets")}/>
      <FresnicaButton label="Open claims" onPress={()=>start("claimables")}/>
    </If>
    <If when={route()==="markets"}><MarketsScreen/></If>
    <If when={route()==="claimables"}><ClaimableScreen now={fixtureNow}/></If>
  </View>;
}
mount(()=> <Fixture/>);
