import { expect, test } from "nsh/test";
import { contactFromPaymentReview, contactMatchesReview, contactMemoType } from "../ui/SendAccountPicker";
import { currentSendBalance } from "../screens/SendScreen";
import type { BalanceSnapshot, PaymentReview } from "../types";

const address = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const review: PaymentReview = {
  operation: "payment", network: "testnet", walletName: "fixture", source: address,
  destination: address, asset: "XLM", amount: "1", feeXlm: "0.0001",
};

test("prepared Send review saves exact typed memo, not formatted display or mutable draft", () => {
  expect(contactFromPaymentReview({...review, memo:"id:00042", memoType:"id", memoValue:"00042"})).toEqual({ address, memoType:"id", memo:"42" });
  expect(contactFromPaymentReview({...review,memo:"text: 42 ",memoType:"text",memoValue:" 42 "})).toEqual({address,memoType:"text",memo:" 42 "});
  expect(contactFromPaymentReview({...review,memo:"id:42"})).toBe(null);
  expect(contactFromPaymentReview({...review,memoType:"id",memoValue:"18446744073709551616"})).toBe(null);
  expect(contactFromPaymentReview(review)).toEqual({address,memoType:"none",memo:""});
});

test("typed contacts are distinguished by address + memo kind + value; legacy numeric text is never ID", () => {
  const legacy={ name:"legacy",address,memo:"42" };
  const id={ name:"id",address,memo:"42",memo_type:"id" as const };
  const exact={address,memoType:"id" as const,memo:"42"};
  expect(contactMemoType(legacy)).toBe("text");
  expect(contactMatchesReview(legacy,exact)).toBe(false);
  expect(contactMatchesReview(id,exact)).toBe(true);
  expect(contactMatchesReview({...id,memo:"43"},exact)).toBe(false);
});

test("Send fresh balance gate rejects cached/foreign account/foreign node/unowned or unauthorized asset", () => {
  const endpoint="https://horizon.example.org";
  const snapshot:BalanceSnapshot={
    exists:true,fromCache:false,sequence:"123",subentryCount:1,xlmBalance:"5",fetchedAtMs:100,
    primaryEndpoint:endpoint,servedEndpoint:endpoint,assets:[{identity:"XLM",balance:"5"},{identity:"USD:"+address,balance:"3"}],
    accountState:{address,subentryCount:1,numSponsoring:0,numSponsored:0,flags:{authRequired:false,authClawbackEnabled:false},balances:[
      {kind:"native",balance:"5",sellingLiabilities:"0"},
      {kind:"credit",code:"USD",issuer:address,balance:"3",buyingLiabilities:"0",sellingLiabilities:"0",isAuthorized:false,isAuthorizedToMaintainLiabilities:false,isClawbackEnabled:false},
    ]}
  };
  expect(currentSendBalance(snapshot,address,endpoint,"XLM",false)).toBe(snapshot);
  expect(currentSendBalance(snapshot,address,endpoint,"XLM",true)).toBe(null);
  expect(currentSendBalance({...snapshot,fromCache:true},address,endpoint,"XLM",false)).toBe(null);
  expect(currentSendBalance(snapshot,"other",endpoint,"XLM",false)).toBe(null);
  expect(currentSendBalance(snapshot,address,"https://other.example.org","XLM",false)).toBe(null);
  expect(currentSendBalance(snapshot,address,endpoint,"USD:"+address,false)).toBe(null);
  expect(currentSendBalance(snapshot,address,endpoint,"unknown",false)).toBe(null);
});
