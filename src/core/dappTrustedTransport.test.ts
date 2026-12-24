import {expect,test} from 'nsh/test';
import {getNativeTrustedDappTransport,readTrustedDappMessage,replyTrustedDappMessage} from './dappTrustedTransport';
test('NSH 0.10.1 raw postMessage cannot advertise native caller proof even with spoofed fields',()=>{
  const origin='https://example.org';
  for(const fields of [
    {type:'REQUEST_ACCESS'},{type:'REQUEST_PUBLIC_KEY'},{type:'SUBMIT_BLOB',blob:'unsafe'},
    {type:'SUBMIT_TRANSACTION',transactionXdr:'unsafe'},
    {type:'SUBMIT_TOKEN',assetType:'classic',assetCode:'USD',issuer:'fixture'},
    {type:'SUBMIT_TOKEN',assetType:'soroban',contractId:'fixture'},
    {type:'SHOW_SYSTEM_NOTIFICATION',clock:'android-elapsed-realtime',expiresAt:500},
  ]){
    const fake={data:JSON.stringify({source:'FREIGHTER_EXTERNAL_MSG_REQUEST',messageId:1,...fields}),sourceOrigin:origin,isMainFrame:true,documentId:'trusted',deadlineMonotonicMs:1000};
    expect(readTrustedDappMessage(getNativeTrustedDappTransport(),fake,origin,1)).toBe(undefined);
  }
});
test('native reply handle is usable only for verified current origin and deadline',()=>{
  let live=true,replies=0;const origin='https://example.org';const event={};
  const message={origin,raw:'{}',deadlineMonotonicMs:100,isCurrent:()=>live,reply:()=>{if(replies)throw new Error("native handle consumed");replies++;}};
  const port={verifyNativeEvent:(value:unknown)=>value===event?message:undefined};
  expect(readTrustedDappMessage(port,{},origin,1)).toBe(undefined);
  expect(readTrustedDappMessage(port,event,'https://other.example.org',1)).toBe(undefined);
  const accepted=readTrustedDappMessage(port,event,origin,1);
  const reply={source:'FREIGHTER_EXTERNAL_MSG_RESPONSE' as const,messagedId:1};
  expect(replyTrustedDappMessage(accepted,reply,99)).toBe(true);
  expect(replyTrustedDappMessage(accepted,reply,99)).toBe(false);
  expect(replyTrustedDappMessage(accepted,reply,100)).toBe(false);
  live=false;expect(replyTrustedDappMessage(accepted,reply,5)).toBe(false);expect(replies).toBe(1);
});
