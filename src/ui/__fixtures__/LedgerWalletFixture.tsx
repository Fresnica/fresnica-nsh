// Synthetic headless fixture. All Horizon data/SSE frames are generated locally.
import { Text, View, effect, cleanup, lifecycle, network as systemNetwork, mount, signal } from "nsh";
import {
  addWatchOnlyWallet, appLocked, assetCatalog, balanceSnapshot, balanceLoading,
  deriveHdWallet, fetchAssetCatalog, fetchOpenOffers, hydrateCachedWalletState, importMnemonicWallet, installHeadlessLedgerTransport,
  invalidateLedgerAfterSubmit, ledgerReadScopeKey, network, networkConfig, openOffers,
  refreshHorizon, selectWallet, selectedWallet, setNetwork, stopLedgerReadLifecycle, syncLedgerReadLifecycle,
  accountSyncMode, pendingTxs, sessionSubmissions, historyOps, preparePaymentOp, submitPaymentOp, type LedgerReadTransport,
} from "../../state/wallet";
import { FresnicaButton, TransactionResult } from "../components";
import type { SubmitResult } from "../../types";
import type { SubmissionJournalRow } from "../../core/submission/journal";

const A="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const B="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const HASH="b".repeat(64);
const phrase="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
function Fixture(){
  const reads=signal(0), latest=signal(0), probes=signal(0), retires=signal(0), opens=signal(0);
  const hold=signal(false), holdCatalog=signal(false), inactive=signal(false), limited=signal(false);
  const checks=signal(0), journalCalls=signal<string[]>([]),posts=signal(0),lostResult=signal<SubmitResult|null>(null);
  let journal:SubmissionJournalRow[]=[], holdJournal=false, nextConfirmed=false;
  let journalResolves:Array<()=>void>=[];
  let ready=false, serial=0, effectSerial=0, openStreams=true, cacheEnabled=false;
  const seedJournal=()=>{const w=selectedWallet();const account=w?.address??A;
    journal=[...journal.filter(row=>row.network!==network()||row.account!==account),
      {network:network(),account,tx_hash:HASH,kind:"payment",state:"submitting",submitted_at:new Date().toISOString()}];
  };
  let pending:Array<()=>void>=[];
  let catalogs:Array<()=>void>=[];
  let streams=new Map<string,Array<object>>();
  const endpoint=()=>networkConfig()?.horizonUrl??"";
  const bump=(s:ReturnType<typeof signal<number>>)=>s.set((s()??0)+1);
  const success=(data:object)=>JSON.stringify({ok:true,...data});
  const values=(net:string,wallet:string,id:number)=>JSON.stringify({
    exists:!inactive(),fromCache:false,fetchedAtMs:Date.now(),sequence:String(id),subentryCount:1,
    xlmBalance:inactive()?"0":String(id),assets:inactive()?[]:[{identity:"XLM",balance:String(id)}],
    primaryEndpoint:endpoint(),servedEndpoint:endpoint(),failoverUsed:false,lastModifiedLedger:nextConfirmed?50:40,
  });
  const mock:LedgerReadTransport & Pick<import("fresnica/native").FresnicaBridge,"submitPreparedPayment"|"preparePayment">={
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
    async preparePayment(net,wallet){
      const addr=wallet==="Ledger A"?A:B;
      return JSON.stringify({prepId:"fixture-prepared",review:{network:net,walletName:wallet,source:addr}});
    },
    async submitPreparedPayment(net,prepId){
      // Synthetic POST boundary. Durable claim must exist before the lost
      // receipt. Same prepared hash can never produce a replacement POST.
      if(journal.some(row=>row.network===net&&row.tx_hash===HASH))throw new Error("transaction-already-recorded");
      if(prepId!=="fixture-prepared")throw new Error("fixture-invalid");
      seedJournal();posts.set(posts()+1);
      throw new Error("Transaction submission status is uncertain for "+HASH+": fixture response lost");
    },
    listSubmissionJournal(net){return JSON.stringify(journal.filter(row=>row.network===net));},
    listPendingTransactions(net){return JSON.stringify(journal.filter(row=>row.network===net&&(row.state==="submitting"||row.state==="uncertain")));},
    async reconcilePendingTransaction(net,wallet,hash){
      checks.set(checks()+1);journalCalls.set([...journalCalls(),net+":"+wallet]);
      const address=wallet==="Ledger A"?A:B;
      const row=journal.find(row=>row.network===net&&row.tx_hash===hash&&row.account===address);
      if(!row)throw new Error("fixture journal absent");
      const updated:SubmissionJournalRow={...row,state:nextConfirmed?"confirmed":"uncertain",ledger:nextConfirmed?50:undefined};
      if(holdJournal)await new Promise<void>(resolve=>journalResolves.push(resolve));
      // Native owns a monotone CAS. Return old receipt when held, but never
      // regress durable confirmed state.
      const latest=journal.find(r=>r.network===net&&r.account===address&&r.tx_hash===hash);
      if(latest?.state!=="confirmed")journal=journal.map(r=>r===latest?updated:r);
      return JSON.stringify(updated);
    },
    getCachedWalletState(){return JSON.stringify({balances:cacheEnabled?{exists:true,fromCache:true,fetchedAtMs:42,sequence:"0",subentryCount:1,
      xlmBalance:"999999",assets:[{identity:"XLM",balance:"999999"}]}:null,history:null,cachedAtMs:cacheEnabled?42:null});},
    async fetchBalances(net,wallet){
      const id=reads()+1;reads.set(id);
      const value=values(net,wallet,id);
      if(!hold())return value;
      return new Promise<string>(resolve=>pending.push(()=>resolve(value)));
    },
    async fetchHistory(net,wallet){
      const address=wallet==="Ledger A"?A:B;
      const included=journal.some(row=>row.network===net&&row.account===address&&row.state==="confirmed");
      return JSON.stringify({exists:true,operations:included?[{operationId:"fixture-op",txHash:HASH,type:"payment",summary:"fixture"}]:[],
        fromCache:false,fetchedAtMs:Date.now()});
    },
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
    <Text>{`Checks ${checks()}`}</Text><Text>{`POSTs ${posts()}`}</Text>
    <Text>{`History ${historyOps().length}`}</Text>
    <Text>{`Ledger ${balanceSnapshot()?.lastModifiedLedger??"none"}`}</Text>
    <Text>{`Result ${lostResult()?.status??"none"}`}</Text>
    <Text>{`Journal calls ${journalCalls().join(",")}`}</Text>
    <Text>{`Pending ${pendingTxs().length}`}</Text><Text>{`Terminal ${sessionSubmissions().length}`}</Text>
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
    <FresnicaButton label="Prepare fixture" onPress={()=>run(()=>preparePaymentOp(B,"1","XLM","none",""))}/>
    <FresnicaButton label="Submit prepared fixture" onPress={()=>run(async()=>{
      const res=await submitPaymentOp("fixture-prepared","fixture-passphrase","fixture-payment");lostResult.set(res);
    })}/>
    <FresnicaButton label="Submit lost response" onPress={()=>run(async()=>{
      await preparePaymentOp(B,"1","XLM","none","");
      const res=await submitPaymentOp("fixture-prepared","fixture-passphrase","fixture-payment");lostResult.set(res);
    })}/>
    <FresnicaButton label="Seed pending" onPress={seedJournal}/>
    <FresnicaButton label="Announce hash" onPress={()=>run(()=>invalidateLedgerAfterSubmit(reqScope(),HASH))}/>
    <FresnicaButton label="Confirm next lookup" onPress={()=>{nextConfirmed=true;}}/>
    <FresnicaButton label="Hold journal" onPress={()=>{holdJournal=true;}}/>
    <FresnicaButton label="Release journal" onPress={()=>{holdJournal=false;journalResolves.shift()?.();}}/>
    <FresnicaButton label="Restart owner" onPress={()=>{stopLedgerReadLifecycle();installHeadlessLedgerTransport(mock);}}/>
    <FresnicaButton label="Derive child" onPress={()=>deriveHdWallet("Ledger Child",1,"long fixture pass",selectedWallet()??undefined)}/>
    {lostResult()?<TransactionResult title="Submitted" hash={lostResult()?.hash} status={lostResult()?.status} network={lostResult()?.network}
      uncertainDescription="Do not send the payment again until its status is resolved." onDone={()=>lostResult.set(null)}/>:null}
  </View>;
}
mount(()=> <Fixture/>);
