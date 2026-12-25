/** Thin native-record adapters for the original RN order and claimable policies. */
import type { OpenOfferRecord, ClaimableBalanceRecord } from "../types";
import type { Asset, Offer } from "./ref/marketsTypes";
import { assetKey } from "./ref/classicAmounts";
import { displayedClaimable, mapClaimableRecord, CLAIMABLE_TTL_MS } from "./ref/claimableRecords";

export function parseOrderAsset(identity: string): Asset {
  if (identity === "XLM") return { kind: "native" };
  const match = /^([a-zA-Z0-9]{1,12}):(G[A-Z2-7]{55})$/.exec(identity);
  if (!match) throw new Error("invalid-order-asset");
  return { kind: "credit", code: match[1]!, issuer: match[2]! };
}

export function asOpenOrder(row: OpenOfferRecord, source: string): Offer {
  if (row.seller !== source || !/^[0-9]+$/.test(row.offerId)) throw new Error("invalid-order-owner");
  // Native pages return canonical integer price components; a textual price
  // alone is display only and may be rounded.
  if (!Number.isSafeInteger(row.price_n) || !Number.isSafeInteger(row.price_d) || row.price_n! <= 0 || row.price_d! <= 0)
    throw new Error("invalid-order-price");
  return { id: row.offerId, seller: source, selling: parseOrderAsset(row.selling),
    buying: parseOrderAsset(row.buying), amount: row.amount, price: { n: row.price_n!, d: row.price_d! } };
}

/** Order review must be retired if the ledger's remaining offer is changed or removed. */
export function sameOpenOrder(row: OpenOfferRecord|undefined, baseline: OpenOfferRecord): boolean {
  return Boolean(row && row.seller === baseline.seller && row.offerId === baseline.offerId
    && row.selling === baseline.selling && row.buying === baseline.buying && row.amount === baseline.amount
    && row.price_n === baseline.price_n && row.price_d === baseline.price_d);
}

export function claimableDisplay(rows: readonly ClaimableBalanceRecord[], source: string, clock: number,
  hasTrustline: (identity: string)=>boolean, userSpam: (id: string)=> boolean | undefined) {
  // Canonical validated native rows are remapped through original policy so
  // malformed identities cannot silently expand what may be signed.
  const mapped=rows.flatMap(row=>{
    if (row.claimant !== source) return [];
    try { const mapped=mapClaimableRecord({id:row.id,amount:row.amount,sponsor:row.sponsor??"",
      asset:row.asset==="XLM"?"native":row.asset,claimants:[{destination:row.claimant,predicate:row.predicate}],
      last_modified_time: row.ledgerTime??row.lastModifiedTime},source);
      // Native snapshot classification is authoritative for the snapshot;
      // the 30-second clock changes eligibility, not its spam taxonomy.
      const risk=row.risk;
      if(risk==="SAFE"||risk==="SUSPECT"||risk==="SPAM")return [{...mapped,risk,riskFlags:Array.isArray(row.riskFlags)?row.riskFlags:mapped.riskFlags}];
      return [mapped]; }
    catch { return []; }
  });
  const order={claimable:0,locked:1,unclaimable:2,unknown:3};
  return mapped.map(row=> displayedClaimable(row,Math.floor(clock/1000),{
    hasTrustline:hasTrustline(assetKey(row.asset as Asset)),userSpam:userSpam(row.id),
  })).sort((a,b)=>order[a.availability]-order[b.availability]||a.id.localeCompare(b.id));
}

export function isFreshClaimable(state:{status:string;fetchedAtMs?:number}, now:number):boolean {
  return state.status==="fresh" && Number.isFinite(state.fetchedAtMs) && now>=state.fetchedAtMs! && now-state.fetchedAtMs!<CLAIMABLE_TTL_MS;
}

function predicateKey(value:unknown):string|undefined {
  let count=0;
  function walk(raw:unknown,depth:number):string {
    if(depth>10||++count>128)throw new Error("claimable-predicate-limit");
    if(raw===null || typeof raw!=="object")return JSON.stringify(raw)??"undefined";
    if(Array.isArray(raw))return "["+raw.map(item=>walk(item,depth+1)).join(",")+"]";
    const record=raw as Record<string,unknown>;
    return "{"+Object.keys(record).sort().map(k=>JSON.stringify(k)+":"+walk(record[k],depth+1)).join(",")+"}";
  }
  try{return walk(value,0);}catch{return undefined;}
}
export function sameClaimable(row:ClaimableBalanceRecord|undefined,baseline:ClaimableBalanceRecord):boolean{
  return !!row&&row.id===baseline.id&&row.claimant===baseline.claimant&&row.asset===baseline.asset&&row.amount===baseline.amount
    &&row.sponsor===baseline.sponsor&&predicateKey(row.predicate)!==undefined&&predicateKey(row.predicate)===predicateKey(baseline.predicate);
}
