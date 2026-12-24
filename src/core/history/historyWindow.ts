import type { HistoryOperation,HistorySnapshot } from "../../types";
import {toHistoryEntry} from "../historyDisplayVisibility";
import {mergeHistoryEntries} from "../ref/loadHistoryWindow";
import {mapHistoryEntry} from "./loadHistoryPage";
import {mapHistoryOperationRecord} from "./mapHistoryOperationRecord";
import type {HorizonOperationLike} from "./horizonOperationLike";
import type {HistoryEntry} from "../ref/historyTypes";
import type {HistoryDependencies} from "./loadHistoryPage";
import {loadHistoryOperationDetails} from "./loadHistoryOperationDetails";
import {enrichClaimableRecords,seedCachedClaimableProof} from "./claimableEffects";
import type {HistoryOperationEffects} from "./HistoryGateway";

// Exact baseline loadHistoryWindow anchor/cursor rules, adapted to retain both
// the original HistoryEntry projection and the existing NSH public DTO.
export const HISTORY_PAGE_SIZE=15;
export type RawPage = HistorySnapshot & { nextCursor?:string|null;continuationCursor?:string|null;rawRecords?:HorizonOperationLike[] };
export interface TimelineState {
  scope:string; source:"empty"|"cache"|"online"; operations:HistoryOperation[];
  nextCursor?:string; stale:boolean; refreshFailed:boolean; headLoading:boolean;
  loadingOlder:boolean; olderError:boolean; backfilling:boolean;
}
const initial=(scope=""):TimelineState=>({scope,source:"empty",operations:[],stale:false,refreshFailed:false,headLoading:false,loadingOlder:false,olderError:false,backfilling:false});
const cursorOf=(page:RawPage)=>page.nextCursor||undefined;

export function mapHistorySnapshot(snapshot:RawPage,address:string):RawPage {
  if(!snapshot.rawRecords)return snapshot;
  // Do not invent missing/mismatched records. Full DTOs must agree with the
  // native exact page identity before the original semantic mappers consume them.
  const byId=new Map(snapshot.operations.map(op=>[op.operationId,op]));
  if(snapshot.rawRecords.length!==snapshot.operations.length)throw new Error("history-record-count");
  const operations=snapshot.rawRecords.map(raw=>{
    const operation=byId.get(raw.id);
    if(!operation || operation.txHash!==raw.transaction_hash || operation.type!==raw.type)throw new Error("history-record-mismatch");
    return {...operation,entry:mapHistoryEntry(mapHistoryOperationRecord(raw),address)};
  });
  if(new Set(operations.map(op=>op.operationId)).size!==operations.length)throw new Error("history-repeated-id");
  return {...snapshot,operations};
}

export async function enrichHistorySnapshot(page:RawPage,address:string,networkId:string,loadEffects:(id:string,signal?:AbortSignal)=>Promise<HistoryOperationEffects>,cached:readonly HistoryOperation[]=[]):Promise<RawPage>{
  if(!page.rawRecords||page.fromCache)return page;
  const deps:HistoryDependencies={networkId,cache:{getSnapshot:()=>({entries:cached.map(op=>toHistoryEntry(op,address))})},
    gateway:{loadOperation:async()=>({status:"not-found"}),loadAccountOperations:async()=>({status:"inactive",address}),
      loadOperationEffects:input=>loadEffects(input.operationId,input.signal)}};
  const records=await enrichClaimableRecords(deps.gateway,seedCachedClaimableProof(deps,page.rawRecords.map(mapHistoryOperationRecord),address),address);
  return {...page,rawRecords:page.rawRecords.map((raw,i)=>({...raw,...(records[i]?.claimableEffects?{claimableEffects:records[i].claimableEffects}:{})}))};
}

export function mergeHistoryOperations(fresh:readonly HistoryOperation[],old:readonly HistoryOperation[],address:string):HistoryOperation[] {
  const byId=new Map(old.map(op=>[op.operationId,op]));fresh.forEach(op=>byId.set(op.operationId,op));
  return mergeHistoryEntries(fresh.map(op=>toHistoryEntry(op,address)),old.map(op=>toHistoryEntry(op,address)))
    .map(entry=>({...byId.get(entry.id)!,entry}));
}
type Load=(cursor:string,limit:number)=>Promise<RawPage>;
type Owner={key:string;address:string;current:()=>boolean};
export function createHistoryWindowOwner(publish:(state:TimelineState)=>void) {
  let model=initial(),generation=0,unverifiedTail:HistoryOperation[]|undefined;
  let acceptedCursors=new Set<string>(),filled=0,fillPages=0;
  const set=(patch:Partial<TimelineState>)=>{model={...model,...patch};publish(model);};
  const reset=(scope="")=>{generation++;unverifiedTail=undefined;acceptedCursors=new Set();filled=0;fillPages=0;model=initial(scope);publish(model);};
  const retire=()=>{generation++;acceptedCursors.clear();if(model.source!=="empty")unverifiedTail=model.operations;set({nextCursor:undefined,headLoading:false,loadingOlder:false,backfilling:false,stale:model.operations.length>0});};
  const ensure=(key:string)=>{if(model.scope!==key)reset(key);};
  function hydrate(key:string,snapshot:RawPage,address:string) {
    ensure(key);if(model.source!=="empty")return;
    const page=mapHistorySnapshot(snapshot,address);
    unverifiedTail=page.operations;
    set({source:"cache",operations:page.operations,stale:true,nextCursor:undefined});
  }
  async function readHead(owner:Owner,load:Load):Promise<RawPage|undefined> {
    ensure(owner.key);
    const version=++generation,prev=model;
    const current=()=>version===generation&&owner.current()&&owner.key===model.scope;
    const cached=unverifiedTail??prev.operations,anchor=cached[0]?.operationId;
    set({headLoading:true,loadingOlder:false,backfilling:false});
    try{
      const head=mapHistorySnapshot(await load("",HISTORY_PAGE_SIZE),owner.address);
      if(!current())return undefined;
      if(head.fromCache)throw new Error("history-live-page-cached");
      if(head.exists===false){unverifiedTail=undefined;acceptedCursors.clear();filled=0;fillPages=0;set({...initial(owner.key),source:"online"});return head;}
      let page=head,fresh=[...head.operations],cursors=new Set<string>(),headPages=1;
      while(anchor&&!fresh.some(op=>op.operationId===anchor)&&cursorOf(page)&&headPages<120){
        const cursor=cursorOf(page)!;if(cursors.has(cursor))throw new Error("history-repeated-cursor");cursors.add(cursor);
        page=mapHistorySnapshot(await load(cursor,HISTORY_PAGE_SIZE),owner.address);headPages++;
        if(!current())return undefined;
        if(page.exists===false||page.fromCache||cursorOf(page)===cursor||cursorOf(page)&&cursors.has(cursorOf(page)!))throw new Error("history-page-partition-changed");
        fresh=mergeHistoryOperations(page.operations,fresh,owner.address);
      }
      const overlap=Boolean(anchor&&fresh.some(op=>op.operationId===anchor));
      if(anchor&&!overlap&&(fresh.length>0||unverifiedTail!==undefined)){
        // The original cache remains display-only until its anchor is proved.
        unverifiedTail=cached;
        acceptedCursors.clear();set({operations:mergeHistoryOperations(fresh,prev.operations,owner.address),source:prev.source,stale:true,refreshFailed:true,nextCursor:undefined});
        return head;
      }
      const connected=!unverifiedTail&&prev.source==="online"&&overlap;
      unverifiedTail=undefined;
      // The native window owns remote cursor admissibility. It returns a retained
      // continuation only if this generation's live head overlapped. Never
      // reuse a persisted or JS-only cursor when native restarted the window.
      const retained=connected&&(head.continuationCursor!==undefined||head.rawRecords===undefined);
      const next=retained?(head.continuationCursor===null?undefined:head.continuationCursor??prev.nextCursor):cursorOf(page);
      acceptedCursors=retained?new Set([...acceptedCursors,...cursors]):cursors;
      if(!retained){filled=fresh.length;fillPages=0;}
      else {filled=Math.max(filled,prev.operations.length);}
      set({source:"online",operations:mergeHistoryOperations(fresh,overlap?cached:[],owner.address),nextCursor:next,stale:false,refreshFailed:false,olderError:connected?prev.olderError:false});
      return head;
    } catch(error) {
      if(current()){set({refreshFailed:true,stale:model.source!=="empty"});}
      throw error;
    } finally {if(current())set({headLoading:false});}
  }
  async function older(owner:Owner,load:Load,automatic=false):Promise<boolean> {
    const cursor=model.nextCursor,version=generation;
    const current=()=>version===generation&&owner.current()&&model.scope===owner.key;
    if(!current()||model.headLoading||model.loadingOlder||model.source!=="online"||model.stale||!cursor||acceptedCursors.has(cursor)||(!automatic&&model.backfilling))return false;
    set({loadingOlder:true,olderError:false});
    try{
      const page=mapHistorySnapshot(await load(cursor,HISTORY_PAGE_SIZE),owner.address);
      if(!current()||model.nextCursor!==cursor)return false;
      const next=cursorOf(page);
      if(page.fromCache||page.exists===false||next===cursor||next&&acceptedCursors.has(next))throw new Error("history-repeated-cursor");
      acceptedCursors.add(cursor);filled+=page.operations.length;fillPages++;
      set({operations:mergeHistoryOperations(page.operations,model.operations,owner.address),nextCursor:next});
      return true;
    } catch(error){if(current())set({olderError:true});return false;}
    finally{if(current())set({loadingOlder:false});}
  }
  async function backfill(owner:Owner,load:Load){
    if(model.backfilling||model.headLoading||model.olderError||model.stale||!model.nextCursor||filled>=500||fillPages>=120)return;
    const version=generation,current=()=>generation===version&&owner.current()&&owner.key===model.scope;
    if(!current())return;
    set({backfilling:true});
    try{while(current()&&filled<500&&fillPages<120&&model.nextCursor){if(!await older(owner,load,true))break;}}
    finally{if(current())set({backfilling:false});}
  }
  return {snapshot:()=>model,reset,retire,hydrate,readHead,loadOlder:older,backfill};
}

export type HistoryDetailResult =
  | {status:"ready";operation:HistoryOperation;fromCache?:boolean}
  | {status:"not-found"|"not-associated"|"unsupported-account"};
export async function projectHistoryDetail(value:HistoryDetailResult & {rawRecord?:HorizonOperationLike},id:string,address:string,networkId:string,loadEffects?:(id:string,signal?:AbortSignal)=>Promise<HistoryOperationEffects>,cached:readonly HistoryOperation[]=[]):Promise<HistoryDetailResult>{
  if(value.status!=="ready")return value;
  if(value.operation.operationId!==id)throw new Error("history-operation-id-mismatch");
  if(!value.rawRecord)return value;
  const raw=value.rawRecord;
  if(raw.id!==id||raw.transaction_hash!==value.operation.txHash||raw.type!==value.operation.type)throw new Error("history-operation-id-mismatch");
  const record=mapHistoryOperationRecord(raw);
  const deps:HistoryDependencies={networkId,cache:{getSnapshot:()=>({entries:cached.map(op=>toHistoryEntry(op,address))})},gateway:{
    ...(loadEffects?{loadOperationEffects:(input:Parameters<NonNullable<HistoryDependencies["gateway"]["loadOperationEffects"]>>[0])=>loadEffects(input.operationId,input.signal)}:{}),
    loadOperation:async()=>({status:"found",record}),
    loadAccountOperations:async()=>({status:"inactive",address}),
  }};
  const result=await loadHistoryOperationDetails(deps,{networkId,id:address,address,identityKind:"classic"},id);
  return result.status==="ready"?{status:"ready",operation:{...value.operation,entry:result.entry},fromCache:value.fromCache}:result;
}
