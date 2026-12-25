import {expect,test} from "nsh/test";
import { createHistoryWindowOwner,projectHistoryDetail,mapHistorySnapshot, type RawPage } from "./historyWindow";
import type {HistoryOperation} from "../../types";
const A="G"+"A".repeat(55),B="G"+"B".repeat(55);
const op=(id:string):HistoryOperation=>({operationId:id,type:"payment",txHash:"a".repeat(64),createdAt:"2026-12-21T01:00:00Z",sourceAccount:A,from:A,to:B,amount:"1",asset:"XLM",summary:"payment"});
const page=(ids:string[],cursor?:string):RawPage=>({exists:true,fromCache:false,fetchedAtMs:123,operations:ids.map(op),nextCursor:cursor});
const make=()=>createHistoryWindowOwner(()=>{});
const owner={key:"mainnet:"+A,address:A,current:()=>true};
const ids=(s:ReturnType<typeof make>)=>s.snapshot().operations.map(o=>o.operationId);
test("history anchor: cached cursor is never reused, head gap traversed before merge and returned observation excludes cache",async()=>{
  const s=make();s.hydrate(owner.key,{...page(["30","20"],"untrusted-cached"),fromCache:true},A);
  expect(s.snapshot().nextCursor).toBe(undefined);
  const seen:string[]=[];
  const h=await s.readHead(owner,async cursor=>{seen.push(cursor);return cursor===""?page(["50","40"],"40"):page(["30"],"30");});
  expect(seen).toEqual(["","40"]);expect(h?.operations.map(x=>x.operationId)).toEqual(["50","40"]);
  expect(ids(s)).toEqual(["50","40","30","20"]);expect(s.snapshot().stale).toBe(false);
});
test("older history retry does not discard previous rows, stale head does not admit cached cursor",async()=>{
  const s=make();await s.readHead(owner,async()=>page(["30"],"30"));
  await s.loadOlder(owner,async()=>{throw new Error("failed");});
  expect(ids(s)).toEqual(["30"]);expect(s.snapshot().olderError).toBe(true);
  await s.loadOlder(owner,async()=>page(["20"],"20"));
  expect(ids(s)).toEqual(["30","20"]);expect(s.snapshot().olderError).toBe(false);
  await s.readHead(owner,async()=>{throw new Error("offline");}).catch(()=>{});
  expect(s.snapshot().stale).toBe(true);
  expect(await s.loadOlder(owner,async()=>page(["10"]))).toBe(false);
  await s.readHead(owner,async()=>page(["30"],"30"));
  expect(s.snapshot().nextCursor).toBe("20");
});
test("missing history cache overlap is stale and has no continuation; scope retire drops old reply",async()=>{
  const s=make();s.hydrate(owner.key,{...page(["10"]),fromCache:true},A);
  await s.readHead(owner,async()=>page(["99"]));
  expect(ids(s)).toEqual(["99","10"]);expect(s.snapshot().stale).toBe(true);expect(s.snapshot().nextCursor).toBe(undefined);
  let release!:(p:RawPage)=>void;const read=s.readHead(owner,()=>new Promise(resolve=>release=resolve));
  s.reset("testnet:"+B);release(page(["100"]));await read;
  expect(ids(s)).toEqual([]);expect(s.snapshot().scope).toBe("testnet:"+B);
});
test("history bounded backfill and repeated cursor protection",async()=>{
  const s=make();await s.readHead(owner,async()=>page(["1000"],"1000"));
  let calls=0;
  await s.backfill(owner,async cursor=>{calls++;const n=Number(cursor);return page(Array.from({length:15},(_,i)=>String(n-i-1)),String(n-15));});
  expect(calls).toBe(34);expect(s.snapshot().operations.length).toBe(511);
  await s.loadOlder(owner,async c=>page(["11"],c));
  expect(s.snapshot().olderError).toBe(true);
});
test("raw history semantics and operation detail require exact operation/account; failed attempts are not payments",async()=>{
  const raw={id:"42",paging_token:"42",type:"payment",type_i:1,created_at:"2026-12-21T01:00:00Z",transaction_hash:"a".repeat(64),transaction_successful:false,source_account:A,from:A,to:B,amount:"10",asset_type:"native"};
  const mapped=mapHistorySnapshot({...page(["42"]),rawRecords:[raw]},A);
  expect(mapped.operations[0].entry?.kind).toBe("failed");
  const result=await projectHistoryDetail({status:"ready",operation:mapped.operations[0],rawRecord:raw},"42",A,"mainnet");
  expect(result.status).toBe("ready");
  expect((await projectHistoryDetail({status:"ready",operation:mapped.operations[0],rawRecord:raw},"42","G"+"C".repeat(55),"mainnet")).status).toBe("not-associated");
});

test("native history continuation only uses a verified live cursor; raw-head fallback does not retain JS cursor",async()=>{
  const s=make();await s.readHead(owner,async()=>page(["30"],"30"));
  await s.loadOlder(owner,async()=>page(["20"],"20"));
  const raw={id:"30",paging_token:"30",type:"payment",type_i:1,created_at:"2026-12-21T01:00:00Z",transaction_hash:"a".repeat(64),transaction_successful:true,source_account:A,from:A,to:B,amount:"1",asset_type:"native"};
  await s.readHead(owner,async()=>({...page(["30"],"30"),rawRecords:[raw],continuationCursor:"20"}));
  expect(s.snapshot().nextCursor).toBe("20");
  await s.readHead(owner,async()=>({...page(["30"],"30"),rawRecords:[raw]}));
  expect(s.snapshot().nextCursor).toBe("30");
});
test("confirmed claimable effect proof yields quantity; mismatched effect does not invent money",()=>{
  const row={id:"42",paging_token:"42",type:"claim_claimable_balance",type_i:15,created_at:"2026-12-21T01:00:00Z",transaction_hash:"a".repeat(64),transaction_successful:true,source_account:A,claimant:A,balance_id:"00000000"+"a".repeat(64)};
  const operation={...op("42"),type:row.type};
  const proof={operationId:"42",complete:true,records:[
    {type:"claimable_balance_claimed",account:A,balanceId:row.balance_id,amount:"2",asset:{kind:"native" as const}},
    {type:"account_credited",account:A,amount:"2",asset:{kind:"native" as const}},
  ]};
  const projected=mapHistorySnapshot({...page([]),operations:[operation],rawRecords:[{...row,claimableEffects:proof}]},A).operations[0].entry;
  expect(projected?.kind).toBe("claimable-reference");
  expect(projected&&"amount" in projected?projected.amount:undefined).toBe("2");
  const invalid=mapHistorySnapshot({...page([]),operations:[operation],rawRecords:[{...row,claimableEffects:{...proof,operationId:"43"}}]},A).operations[0].entry;
  expect(invalid&&"amount" in invalid?invalid.amount:undefined).toBe(undefined);
});
