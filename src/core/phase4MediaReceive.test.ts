import {expect,test} from 'nsh/test';
import {buildRequestDraftUri,receiveAssetChoices} from './ref/requestProductFlow';
import {parseRequestInput,PUBLIC_NETWORK_PASSPHRASE} from './ref/requestUri';
import type {StellarTrustlineBalance,StellarPaymentMemo} from './ref/stellarTypes';
import {createQuoteLifecycle} from './quoteLifecycle';
import {createAccountAvatarDiskCache} from './accountAvatarDiskCache';
import {XLM_QUOTE_TTL_MS} from '../state/valuation';
import type {FiatCurrency,XlmQuote} from '../state/valuation';
const A='G'+'A'.repeat(55),B='G'+'B'.repeat(55),C='G'+'C'.repeat(55);
const account={id:'fixture',address:A,networkId:'testnet',identityKind:'classic' as const};
const network={id:'testnet',networkPassphrase:'Test SDF Network ; September 2015'};
const isClassicAccountAddress=(address:string)=>[A,B,C].includes(address);
const deps={network,gateway:{isClassicAccountAddress}};
const credit={kind:'credit' as const,code:'USD',issuer:B};
const line:StellarTrustlineBalance={...credit,balance:'1',limit:'2',buyingLiabilities:'0.9999999',sellingLiabilities:'0',isAuthorized:true,isAuthorizedToMaintainLiabilities:false,isClawbackEnabled:false};
const rejected=(fn:()=>unknown)=>{try{fn();return false;}catch{return true;}};
test('Receive exact trustline capacity, authorization and account/network scope',()=>{
  const balances=[line,{...line,issuer:C,buyingLiabilities:'1'},{...line,code:'LOCK',isAuthorized:false},{...line,code:'UNKNOWN',limit:undefined},{...line,code:'BROKEN',balance:'1.00000001'}];
  const state={status:'active' as const,account:{address:A,subentryCount:1,numSponsoring:0,numSponsored:0,flags:{authRequired:false,authClawbackEnabled:false},balances}};
  expect(receiveAssetChoices(account,'testnet',state)).toEqual([{kind:'native'},credit]);
  expect(receiveAssetChoices(account,'testnet',{status:'inactive',address:A})).toEqual([{kind:'native'}]);
  expect(rejected(()=>receiveAssetChoices(account,'mainnet',state))).toBe(true);
  expect(rejected(()=>receiveAssetChoices(account,'testnet',{status:'active',account:{...state.account,address:B}}))).toBe(true);
  expect(rejected(()=>receiveAssetChoices({...account,hidden:true},'testnet',state))).toBe(true);
});
test('Receive SEP-7 roundtrip preserves asset issuer, network and typed memos; invalid draft fails without fallback',()=>{
  const memos:StellarPaymentMemo[]=[{type:'text',value:'invoice 1'},{type:'id',value:'18446744073709551615'},{type:'hash',value:'ab'.repeat(32)},{type:'return',value:'cd'.repeat(32)}];
  for(const memo of memos){
    const uri=buildRequestDraftUri(deps,account,{asset:credit,amount:'1.25',memo,message:'invoice'},[{kind:'native'},credit]);
    const parsed=parseRequestInput({currentNetwork:network,isClassicAccountAddress},uri);
    expect(parsed.status).toBe('accepted');if(parsed.status!=='accepted')throw new Error('invalid roundtrip');
    expect(parsed.intent).toEqual({syntax:'sep7-pay',destination:A,asset:credit,amount:'1.25',memo,message:'invoice',networkId:'testnet',networkPassphrase:network.networkPassphrase});
    const wrong=parseRequestInput({currentNetwork:{id:'mainnet',networkPassphrase:PUBLIC_NETWORK_PASSPHRASE},isClassicAccountAddress},uri);
    expect(wrong.status==='rejected'&&wrong.reason).toBe('network-mismatch');
  }
  const flexible=parseRequestInput({currentNetwork:network,isClassicAccountAddress},buildRequestDraftUri(deps,account,{asset:credit},[credit]));
  expect(flexible.status==='accepted'&&flexible.intent.amount).toBe(undefined);
  expect(rejected(()=>buildRequestDraftUri(deps,account,{asset:{...credit,issuer:C}},[credit]))).toBe(true);
  expect(rejected(()=>buildRequestDraftUri(deps,account,{asset:credit,amount:'0'},[credit]))).toBe(true);
  expect(rejected(()=>buildRequestDraftUri(deps,account,{asset:credit,memo:{type:'id',value:'18446744073709551616'}},[credit]))).toBe(true);
});

test('Quote expiry on observation, currency supersession, background cancellation and fresh foreground request',async()=>{
  let now=1_000_000;
  const calls:{currency:FiatCurrency;signal:AbortSignal;resolve:(q:XlmQuote)=>void}[]=[];
  const owner=createQuoteLifecycle({now:()=>now,publish:()=>{},load:(currency,force,signal)=>new Promise(resolve=>{calls.push({currency,signal,resolve});})});
  const context={currency:'USD' as FiatCurrency,foreground:true,active:true,available:true,clearOnError:true};
  const q=(currency:FiatCurrency,updatedAt=now):XlmQuote=>({currency,updatedAt,rate:'0.15000000',source:'CoinGecko'});
  try{
    owner.update(context);const first=owner.refresh();expect(calls.length).toBe(1);
    owner.update({...context,currency:'EUR'});const second=owner.refresh();expect(calls[0].signal.aborted).toBe(true);
    calls[0].resolve(q('USD'));expect(await first).toBe(null);
    calls[1].resolve(q('EUR'));expect((await second)?.currency).toBe('EUR');
    now+=XLM_QUOTE_TTL_MS;
    const expired=owner.refresh(true);expect(owner.snapshot().quote).toBe(null);
    calls[2].resolve(q('EUR',now-XLM_QUOTE_TTL_MS));expect(await expired).toBe(null);expect(owner.snapshot().error).toBe(true);
    const pending=owner.refresh();owner.update({...context,currency:'EUR',foreground:false});expect(calls[3].signal.aborted).toBe(true);
    calls[3].resolve(q('EUR'));expect(await pending).toBe(null);expect(owner.snapshot().quote).toBe(null);
    owner.update({...context,currency:'EUR'});const resume=owner.refresh();expect(calls.length).toBe(5);
    calls[4].resolve(q('EUR'));expect((await resume)?.updatedAt).toBe(now);
  }finally{owner.close();}
});

test('Avatar disk cache opt-in, network partition, ordered disable and bounded eviction',async()=>{
  let now=1;const values=new Map<string,string>();
  const storage={getItem:async(key:string)=>values.get(key)??null,setItem:async(key:string,value:string)=>{values.set(key,value);},removeItem:async(key:string)=>{values.delete(key);}};
  const main=createAccountAvatarDiskCache(storage,'mainnet',()=>now), testnet=createAccountAvatarDiskCache(storage,'testnet',()=>now);
  const first='data:image/png;base64,AAAA',second='data:image/png;base64,BBBB';
  try{
    await main.write(A,first);expect(await main.read(A)).toBe(undefined);expect(values.size).toBe(0);
    main.setEnabled(true);testnet.setEnabled(true);await main.write(A,first);await testnet.write(A,second);
    expect((await main.read(A))?.uri).toBe(first);expect((await testnet.read(A))?.uri).toBe(second);
    for(let i=0;i<65;i++){now++;await main.write('fixture-'+i,first);}
    expect(await main.read(A)).toBe(undefined);expect(await testnet.read(A)).toBe(undefined);
    expect((await main.read('fixture-64'))?.uri).toBe(first);
    now+=7*24*60*60*1000;expect(await main.read('fixture-64')).toBe(undefined);
    main.setEnabled(false);main.setEnabled(true);expect(await main.read('fixture-63')).toBe(undefined);expect(values.size).toBe(0);
  }finally{main.close();testnet.close();}
});
