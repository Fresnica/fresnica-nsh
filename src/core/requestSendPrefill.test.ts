import { expect, test } from "nsh/test";
import { FresnicaBridge } from "fresnica/native";
import { resolveRequestSendPrefill } from "./requestSendPrefill";
import type { BalanceSnapshot, ParsedSep7Uri, WalletSummary } from "../types";

const destination = "GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const issuer = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const payer: WalletSummary = {name:"fixture",address:destination, walletType:"secret",network:"mainnet",protected:true};
const snapshot: BalanceSnapshot = {exists:true,fromCache:false,sequence:"1",subentryCount:1,xlmBalance:"10",assets:[],
  balanceLines:[{asset:{kind:"native",code:"XLM"},balance:"10"},
    {asset:{kind:"credit",code:"USD",issuer},balance:"10",sellingLiabilities:"1",buyingLiabilities:"0",limit:"100",isAuthorized:true}]};

test("SEP-7 native parser and Send prefill preserve requested issued asset, canonical Memo and message", () => {
  const parsed = JSON.parse(new FresnicaBridge().parseSep7Uri(`web+stellar:pay?destination=${destination}&asset_code=USD&asset_issuer=${issuer}&amount=2.5&memo=0007&memo_type=MEMO_ID&msg=invoice`)) as ParsedSep7Uri;
  expect(resolveRequestSendPrefill(parsed,payer,"mainnet",snapshot)).toEqual({kind:"ready",destination,asset:`USD:${issuer}`,amount:"2.5",memoType:"id",memoValue:"7",message:"invoice"});
  expect(resolveRequestSendPrefill(parsed,payer,"mainnet",{...snapshot,balanceLines:snapshot.balanceLines!.slice(0,1)})).toEqual({kind:"blocked",reason:"asset-unavailable"});
  expect(resolveRequestSendPrefill(parsed,{...payer,protected:false},"mainnet",snapshot)).toEqual({kind:"blocked",reason:"account-ineligible"});
  expect(resolveRequestSendPrefill(parsed,{...payer,network:"testnet"},"testnet",snapshot)).toEqual({kind:"blocked",reason:"account-ineligible"});
  expect(resolveRequestSendPrefill(parsed,payer,"mainnet",{...snapshot,balanceLines:snapshot.balanceLines!.map(line=>({...line,isAuthorized:false}))})).toEqual({kind:"blocked",reason:"asset-unavailable"});
});

test("SEP-7 native prefill replaces former recipient fields with exact empty inputs", () => {
  const parsed = JSON.parse(new FresnicaBridge().parseSep7Uri(`web+stellar:pay?destination=${destination}`)) as ParsedSep7Uri;
  expect(resolveRequestSendPrefill(parsed,payer,"mainnet",snapshot)).toEqual({kind:"ready",destination,asset:"XLM",amount:"",memoType:"none",memoValue:""});
  expect(resolveRequestSendPrefill(parsed,payer,"mainnet",{...snapshot,balanceLines:snapshot.balanceLines!.slice(1)})).toEqual({kind:"blocked",reason:"asset-unavailable"});
});
