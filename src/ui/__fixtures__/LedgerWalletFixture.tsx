// Synthetic headless fixture. All Horizon data/SSE frames are generated locally.
import { Text, View, effect, cleanup, lifecycle, network as systemNetwork, mount, signal } from "nsh";
import {
  addWatchOnlyWallet, appLocked, assetCatalog, balanceSnapshot, balanceLoading,
  deriveHdWallet, fetchAssetCatalog, fetchOpenOffers, hydrateCachedWalletState, importMnemonicWallet, installHeadlessLedgerTransport,
  invalidateLedgerAfterSubmit, ledgerReadScopeKey, network, networkConfig, openOffers,
  refreshHorizon, selectWallet, selectedWallet, setNetwork, stopLedgerReadLifecycle, syncLedgerReadLifecycle,
  accountSyncMode, type LedgerReadTransport,
} from "../../state/wallet";
import { FresnicaButton } from "../components";

const A="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const B="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const phrase="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
function Fixture(){
  const reads=signal(0), latest=signal(0), probes=signal(0), retires=signal(0), opens=signal(0);
  const hold=signal(false), holdCatalog=signal(false), inactive=signal(false), limited=signal(false);
  let ready=false, serial=0, effectSerial=0, openStreams=true, cacheEnabled=false;
  let pending:Array<()=>void>=[];
  let catalogs:Array<()=>void>=[];
  let streams=new Map<string,Array<object>>();
  const endpoint=()=>networkConfig()?.horizonUrl??"";
  const bump=(s:ReturnType<typeof signal<number>>)=>s.set((s()??0)+1);
  const success=(data:object)=>JSON.stringify({ok:true,...data});
  const values=(net:string,wallet:string,id:number)=>JSON.stringify({
    exists:!inactive(),fromCache:false,fetchedAtMs:Date.now(),sequence:String(id),subentryCount:1,
    xlmBalance:inactive()?"0":String(id),assets:inactive()?[]:[{identity:"XLM",balance:String(id)}],
    primaryEndpoint:endpoint(),servedEndpoint:endpoint(),failoverUsed:false,
  });
  const mock:LedgerReadTransport={
    async probeLedgerNode(net,_endpoint){
      bump(probes);return limited()?JSON.stringify({ok:false,kind:"rate-limited",retryAfterMs:60000}):
        success({networkPassphrase:net==="mainnet"?"Public Global Stellar Network ; September 2015":"Test SDF Network ; September 2015"});
    },
    async latestAccountEffect(){bump(latest);return success({exists:!inactive(),token:inactive()?null:String(effectSerial)});},
    async confirmMissingAccount(){return success({missing:inactive()});},
    startAccountEffects(){const id=String(++serial);bump(opens);streams.set(id,openStreams?[{kind:"open"}]:[]);return id;},
    drainAccountEffects(id){const active=streams.has(id),events=streams.get(id)??[];if(active)streams.set(id,[]);return JSON.stringify({events,active});},
    stopAccountEffects(id){return streams.delete(id);},
    retireLedgerReads(){bump(retires);streams.clear();return true;},
    getCachedWalletState(){return JSON.stringify({balances:cacheEnabled?{exists:true,fromCache:true,fetchedAtMs:42,sequence:"0",subentryCount:1,
      xlmBalance:"999999",assets:[{identity:"XLM",balance:"999999"}]}:null,history:null,cachedAtMs:cacheEnabled?42:null});},
    async fetchBalances(net,wallet){
      const id=reads()+1;reads.set(id);
      const value=values(net,wallet,id);
      if(!hold())return value;
      return new Promise<string>(resolve=>pending.push(()=>resolve(value)));
    },
    async fetchHistory(){return JSON.stringify({operations:[],fromCache:false,fetchedAtMs:Date.now()});},
    async fetchOpenOffers(_net,wallet){return JSON.stringify([{offerId:wallet,amount:"1"}]);},
    async fetchClaimableBalances(){return "[]";},
    async fetchLiquidityPools(){return "[]";},
    async fetchAssetCatalog(net){const value=JSON.stringify({entries:[{identity:`CAT-${net}`}]});
      if(!holdCatalog())return value;
      return new Promise<string>(resolve=>catalogs.push(()=>resolve(value)));},
    async fetchOrderBook(){return "{}";},async fetchPairTrades(){return "{}";},async refreshContractToken(){return "{}";},
  };
  const run=(fn:()=>Promise<unknown>)=>{void fn().catch(()=>{});};
  const start=()=>{
    if(ready)return;
    addWatchOnlyWallet(A,"Ledger A");addWatchOnlyWallet(B,"Ledger B");selectWallet("Ledger A");
    ready=true;installHeadlessLedgerTransport(mock);
  };
  effect(()=>{lifecycle();systemNetwork();appLocked();queueMicrotask(()=>{if(ready)syncLedgerReadLifecycle();});});
  cleanup(stopLedgerReadLifecycle);
  const reqScope=()=>{const w=selectedWallet();return w?{network:network(),account:w.address}:null;};
  const emit=()=>{effectSerial++;for(const q of streams.values())q.push({kind:"effect",token:String(effectSerial)});};
  return <View>
    <FresnicaButton label="Start ledger" onPress={start}/>
    <Text>{`Reads ${reads()}`}</Text><Text>{`Latest ${latest()}`}</Text><Text>{`Probes ${probes()}`}</Text>
    <Text>{`Retires ${retires()}`}</Text><Text>{`Streams ${opens()}`}</Text>
    <Text>{`Mode ${accountSyncMode()}`}</Text>
    <Text>{`Account ${selectedWallet()?.name??"none"}`}</Text>
    <Text>{`Balance ${balanceSnapshot()?.xlmBalance??"none"}`}</Text>
    <Text>{`Cache ${balanceSnapshot()?.fromCache??false}`}</Text>
    <Text>{`Loading ${balanceLoading()}`}</Text>
    <Text>{`Offers ${openOffers().map(o=>o.offerId).join(",")}`}</Text>
    <Text>{`Catalog ${assetCatalog().map(a=>a.identity).join(",")}`}</Text>
    <Text>{`Scope ${ledgerReadScopeKey()}`}</Text>
    <FresnicaButton label="Emit effect" onPress={emit}/>
    <FresnicaButton label="Emit duplicate" onPress={()=>{for(const q of streams.values())q.push({kind:"effect",token:String(effectSerial)});}}/>
    <FresnicaButton label="Fail stream" onPress={()=>{openStreams=false;for(const q of streams.values())q.push({kind:"failure",reason:"failed"});}}/>
    <FresnicaButton label="Restore stream" onPress={()=>{openStreams=true;}}/>
    <FresnicaButton label="Hydrate old cache" onPress={()=>{cacheEnabled=true;hydrateCachedWalletState();}}/>
    <FresnicaButton label="Force read" onPress={()=>run(()=>refreshHorizon({force:true}))}/>
    <FresnicaButton label="Normal read" onPress={()=>run(()=>refreshHorizon())}/>
    <FresnicaButton label="Post-submit invalidation" onPress={()=>run(()=>invalidateLedgerAfterSubmit(reqScope()))}/>
    <FresnicaButton label="Toggle hold" onPress={()=>hold.set(!hold())}/>
    <FresnicaButton label="Resolve oldest" onPress={()=>pending.shift()?.()}/>
    <FresnicaButton label="Resolve newest" onPress={()=>pending.pop()?.()}/>
    <FresnicaButton label="Switch B" onPress={()=>selectWallet("Ledger B")}/>
    <FresnicaButton label="Switch A" onPress={()=>selectWallet("Ledger A")}/>
    <FresnicaButton label="Switch node" onPress={()=>{
      networkConfig.set({...networkConfig()!,horizonUrl:"https://fixture-node.example"});
      syncLedgerReadLifecycle();
    }}/>
    <FresnicaButton label="Toggle offline account" onPress={()=>inactive.set(!inactive())}/>
    <FresnicaButton label="Toggle rate limit" onPress={()=>limited.set(!limited())}/>
    <FresnicaButton label="Toggle lock" onPress={()=>appLocked.set(!appLocked())}/>
    <FresnicaButton label="Hold catalog" onPress={()=>{holdCatalog.set(true);run(()=>fetchAssetCatalog(true));}}/>
    <FresnicaButton label="Fresh catalog" onPress={()=>{holdCatalog.set(false);run(()=>fetchAssetCatalog(true));}}/>
    <FresnicaButton label="Resolve catalog" onPress={()=>catalogs.shift()?.()}/>
    <FresnicaButton label="Switch network" onPress={()=>run(()=>setNetwork(network()==="mainnet"?"testnet":"mainnet"))}/>
    <FresnicaButton label="Protected parent" onPress={()=>{importMnemonicWallet("Ledger Parent",phrase,"long fixture pass","long fixture pass");run(()=>fetchOpenOffers());}}/>
    <FresnicaButton label="Derive child" onPress={()=>deriveHdWallet("Ledger Child",1,"long fixture pass")}/>
  </View>;
}
mount(()=> <Fixture/>);
