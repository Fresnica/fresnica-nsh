import {test,expect} from "nsh/test";
import { asOpenOrder, claimableDisplay, isFreshClaimable, parseOrderAsset, sameOpenOrder, sameClaimable } from "./marketClaimableView";
import { filterOpenOrders, openOrderAssets } from "./ref/orderListQuery";
import type { OpenOfferRecord, ClaimableBalanceRecord } from "../types";
const A="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const B="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const USD="USD:"+B;
const offer:OpenOfferRecord={offerId:"42",seller:A,selling:"XLM",buying:USD,amount:"10.0",price:"0.33",price_n:1,price_d:3};
const claim:ClaimableBalanceRecord={id:"00000000"+"a".repeat(64),asset:"XLM",amount:"1",claimant:A,sponsor:B,claimantsCount:2,
  predicate:{not:{abs_before:"100"}},risk:"SAFE",riskFlags:[]};
test("market real native offer adapter uses full issuer identity, rational price and original directional query",()=>{
 const a=asOpenOrder(offer,A),b=asOpenOrder({...offer,offerId:"99",selling:USD,buying:"XLM"},A);
 expect(a.price).toEqual({n:1,d:3});
 expect(filterOpenOrders([a,b],{text:"XLM -> USD"}).map(o=>o.id)).toEqual(["42"]);
 expect(filterOpenOrders([a,b],{text:"USD / XLM"}).map(o=>o.id)).toEqual(["42","99"]);
 expect(filterOpenOrders([a,b],{text:"",asset:parseOrderAsset("USD:"+A)})).toEqual([]);
 expect(filterOpenOrders([a,b],{text:"42 "+B})).toEqual([a]);
 expect(openOrderAssets([],parseOrderAsset(USD))).toEqual([parseOrderAsset(USD)]);
 expect(sameOpenOrder({...offer,amount:"5"},offer)).toBe(false);
 expect(sameOpenOrder({...offer,price_n:3},offer)).toBe(false);
 expect(sameOpenOrder(undefined,offer)).toBe(false);
});
test("claimable original time rules move locked to ready and expire at exact absolute boundary",()=>{
 const until:ClaimableBalanceRecord={...claim,predicate:{abs_before:"100"}};
 expect(claimableDisplay([claim],A,99000,()=>false,()=>undefined)[0]?.availability).toBe("locked");
 expect(claimableDisplay([claim],A,100000,()=>false,()=>undefined)[0]?.availability).toBe("claimable");
 expect(claimableDisplay([until],A,99000,()=>false,()=>undefined)[0]?.availability).toBe("claimable");
 expect(claimableDisplay([until],A,100000,()=>false,()=>undefined)[0]?.availability).toBe("unclaimable");
});
test("claimable sponsor is not a claimant, unknown relative predicate cannot claim, cache never authorizes",()=>{
 expect(claimableDisplay([claim],B,100000,()=>false,()=>undefined)).toEqual([]);
 expect(claimableDisplay([{...claim,predicate:{rel_before:"50"},ledgerTime:"1970-01-01T00:00:01Z"}],A,100000,()=>false,()=>undefined)[0]?.availability).toBe("unknown");
 expect(isFreshClaimable({status:"cached",fetchedAtMs:1},100)).toBe(false);
 expect(isFreshClaimable({status:"fresh",fetchedAtMs:1},3600001)).toBe(false);
 expect(isFreshClaimable({status:"fresh",fetchedAtMs:2},1)).toBe(false);
 expect(isFreshClaimable({status:"fresh",fetchedAtMs:1},2)).toBe(true);
 expect(sameClaimable({...claim,amount:"2"},claim)).toBe(false);
 expect(sameClaimable({...claim,predicate:{unconditional:true}},claim)).toBe(false);
});
