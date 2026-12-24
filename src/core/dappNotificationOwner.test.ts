import {expect,test} from 'nsh/test';
import {createDappNotificationOwner,type NotificationReview} from './dappNotificationOwner';
import type {DappNotificationResponse} from './ref/freighterSession';
const fixture=()=>{
  let now=100,live=true,allowed=true,review:NotificationReview|null=null,timer:(()=>void)|undefined;
  const responses:DappNotificationResponse[]=[];let posted=0;
  const lease={origin:'https://example.org',isCurrent:()=>live,allowed:()=>allowed,reply:(result:DappNotificationResponse)=>responses.push(result)};
  const owner=createDappNotificationOwner({native:{now:()=>now,show:()=>{posted++;return true;}},publish:r=>{review=r;},schedule:fn=>{timer=fn;return()=>{if(timer===fn)timer=undefined;};}});
  const receive=(id:number,expiresAt=150)=>owner.receive({kind:'notification',messageId:id,title:'Title',body:'Body',expiresAt},lease);
  return {owner,receive,lease,responses,review:()=>review,posted:()=>posted,time:(t:number)=>{now=t;},tick:()=>timer?.(),retire:()=>{live=false;},revoke:()=>{allowed=false;}};
};
test('notification one-time approval is not cached, denial does not deliver',()=>{
  const f=fixture();expect(f.receive(1)).toBe(true);const first=f.review()!;f.owner.answer(first,true);f.owner.answer(first,true);
  expect(f.posted()).toBe(1);expect(f.responses.map(x=>x.shown)).toEqual([true]);
  expect(f.receive(2)).toBe(true);expect(f.posted()).toBe(1);f.owner.answer(f.review()!,false);expect(f.responses.map(x=>x.shown)).toEqual([true,false]);
});
test('notification uses original elapsed budget and rejects early wakes, late approval and invalid windows',()=>{
  const f=fixture();expect(f.receive(1,5101)).toBe(false);expect(f.receive(2,150)).toBe(true);
  f.time(120);f.tick();expect(f.review()?.messageId).toBe(2);const expired=f.review()!;
  f.time(150);f.owner.answer(expired,true);expect(f.posted()).toBe(0);expect(f.responses.map(x=>x.shown)).toEqual([false,false]);
  expect(f.receive(3,170)).toBe(true);f.time(170);f.tick();expect(f.review()).toBe(null);expect(f.responses.at(-1)?.shown).toBe(false);
});
test('revoked connection or retired native document cannot post; no reply to old document',()=>{
  const f=fixture();f.receive(1);f.revoke();f.owner.answer(f.review()!,true);expect(f.posted()).toBe(0);expect(f.responses.at(-1)?.shown).toBe(false);
  const g=fixture();g.receive(2);const old=g.review()!;g.retire();g.owner.retire();g.owner.answer(old,true);expect(g.posted()).toBe(0);expect(g.responses).toEqual([]);
});
test('unavailable native trusted-clock/delivery and unverified messages fail closed',()=>{
  const f=fixture();let shown=false;
  const owner=createDappNotificationOwner({publish:r=>{shown=Boolean(r);}});
  const d={kind:'notification' as const,messageId:1,title:'t',body:'b',expiresAt:150};
  expect(owner.receive(d,undefined)).toBe(false);expect(f.responses).toEqual([]);
  expect(owner.receive(d,f.lease)).toBe(false);expect(shown).toBe(false);expect(f.responses.at(-1)?.shown).toBe(false);
});

// Exact companion Demo PR23 sender fixture. This is an offline trusted-lease
// model, not a claim that NSH's current raw WebView supplies native authority.
import {sendSystemNotificationRequest} from './__fixtures__/stellarDemoNotification';
import {createFreighterSession} from './ref/freighterSession';
import {toBase64,utf8fromString} from './ref/bytes';
test('actual Demo sender uses one shared native budget independently of sign review, and reload retires both',async()=>{
  const origin='https://example.org';
  let now=100,live=true,review:NotificationReview|null=null,posted=0;
  const currentReview=()=>review as NotificationReview|null;
  let timer:(()=>void)|undefined;
  const selected={accountId:'synthetic',address:'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',networkId:'stellar-mainnet',networkPassphrase:'Public Global Stellar Network ; September 2015',networkUrl:'https://horizon.stellar.org',revision:1};
  const session=createFreighterSession({origin,token:'test',initial:selected,current:()=>selected,persistedAllowed:()=>true,persistedNotificationAllowed:()=>true,notificationNow:()=>now});
  const owner=createDappNotificationOwner({native:{now:()=>now,show:(site,title,body,expiresAt)=>{
    expect(site).toBe(origin);expect(title).toBe('Fresnica DApp Demo');expect(body.length>0).toBe(true);
    expect(expiresAt>now).toBe(true);posted++;return true;
  }},publish:r=>{review=r;},schedule:fn=>{timer=fn;return()=>{if(timer===fn)timer=undefined;};}});
  type Listener=(event:MessageEvent)=>void;
  let listener:Listener|undefined;
  let lastPayload:unknown;
  const target={location:{origin},stellar:{notificationNow:()=>now},
    addEventListener:(_event:string,fn:Listener)=>{listener=fn;},
    removeEventListener:(_event:string,fn:Listener)=>{if(listener===fn)listener=undefined;},
    postMessage:(payload:unknown,targetOrigin:string)=>{
      expect(targetOrigin).toBe(origin);lastPayload=payload;
      const decision=session.receive(JSON.stringify(payload),origin);
      if(decision.kind==='notification')owner.receive(decision,{origin,isCurrent:()=>live&&session.isLive(),allowed:()=>session.notificationAllowed(),reply:response=>listener?.({source:target,origin,data:response} as unknown as MessageEvent)});
    }};
  const sign=(id:number)=>session.receive(JSON.stringify({source:'FREIGHTER_EXTERNAL_MSG_REQUEST',messageId:id,type:'SUBMIT_TRANSACTION',transactionXdr:toBase64(utf8fromString('AAAAAgAAAABtest'))}),origin);
  expect(sign(1).kind).toBe('sign-transaction');
  const timely=sendSystemNotificationRequest(target,'notice-1',50);
  expect(currentReview()?.expiresAt).toBe(150);
  now=140;timer?.();expect(currentReview()?.messageId).toBe('notice-1');
  owner.answer(currentReview()!,true);expect(await timely).toBe(true);expect(posted).toBe(1);
  expect(session.receive(JSON.stringify(lastPayload),origin).kind).toBe('drop');
  expect(session.finishSign({status:'declined'})?.messagedId).toBe(1);
  expect(sign(2).kind).toBe('sign-transaction');
  const expired=sendSystemNotificationRequest(target,'notice-2',10);
  now=150;timer?.();expect(await expired).toBe(false);expect(posted).toBe(1);
  expect(session.finishSign({status:'declined'})?.messagedId).toBe(2);
  const pending=sendSystemNotificationRequest(target,'notice-3',10);
  expect(sign(3).kind).toBe('sign-transaction');
  const retired=currentReview()!;live=false;session.revoke();owner.retire();owner.answer(retired,true);
  expect(posted).toBe(1);expect(session.finishSign({status:'declined'})).toBe(null);
  now=160;expect(await pending).toBe(false);
});
