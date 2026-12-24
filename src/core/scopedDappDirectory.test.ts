import {test,expect} from "nsh/test";
import {createScopedCatalogOwner,liveFeaturedDapps,decodeCatalogSnapshot,decodeDappDetail,migrateLegacyFavorites,migrateLegacyOrigins,savedCatalogDapp,savedDappListing,uniqueDappByOrigin,toggleSavedDapp,validatedDappDataUri,validDisplayIconUrl,filterDappRows,type CatalogView} from "./scopedDappDirectory";
import type {DappCatalogItem,NetworkId} from "../types";
const one:DappCatalogItem={id:"one",name:"Blend",description:"Lending",category:"DeFi",origin:"https://wallet.example.com",url:"https://wallet.example.com/one"};
const two:DappCatalogItem={...one,id:"two",name:"Other",url:"https://wallet.example.com/two"};
const snapshot=(net:NetworkId,entries:DappCatalogItem[])=>({network:net,schemaVersion:1,entries,featured:[],fetchedAtMs:100,fromCache:false,stale:false});
test("directory uses exact network, full origin binding and strict original filtering",()=>{
 expect(decodeCatalogSnapshot(snapshot("mainnet",[one]),"mainnet").entries).toEqual([one]);
 expect(()=>decodeCatalogSnapshot(snapshot("mainnet",[one]),"testnet")).toThrow();
 expect(()=>decodeCatalogSnapshot(snapshot("mainnet",[{...one,origin:"https://evil.example.com"}]),"mainnet")).toThrow();
 expect(uniqueDappByOrigin([one,two],one.origin)).toBe(undefined);
 expect(filterDappRows([one,two],"DeFi","Blend")).toEqual([one]);
 expect(filterDappRows([one],"DeFi","evil.example.com")).toEqual([]);
});
test("favorite stable id+origin preserves separate same-origin paths; legacy retains origin only",()=>{
 const a=savedCatalogDapp({...one,url:one.url+"?token=private"})!,b=savedCatalogDapp(two)!;
 expect(a.launchUrl).toBe(one.url);expect(a.key===b.key).toBe(false);
 const saved=toggleSavedDapp(toggleSavedDapp([],a),b);
 expect(saved.length).toBe(2);
 expect(savedDappListing(a,[two])).toBe(undefined);
 expect(migrateLegacyFavorites([one.url+"?private=secret","https://127.0.0.1/x"])[0]!.launchUrl).toBe(one.origin+"/");
 expect(migrateLegacyOrigins([one.url,two.url,"http://wallet.example.com","https://127.0.0.1/"])).toEqual([one.origin]);
});
test("public detail must match exact selected directory identity and destination",()=>{
 const detail={id:one.id,title:one.name,description:one.description,category:one.category,websiteUrl:one.url,longDescription:"Long description",developerName:"Developer"};
 const raw={network:"mainnet",detail,stale:false,fetchedAtMs:100};
 expect(decodeDappDetail(raw,"mainnet",one)?.detail.websiteUrl).toBe(one.url);
 expect(decodeDappDetail(raw,"testnet",one)).toBe(undefined);
 expect(decodeDappDetail({...raw,detail:{...detail,websiteUrl:two.url}},"mainnet",one)).toBe(undefined);
});
test("raw SVG scripts and private icon URLs never enter renderer",()=>{
 const unsafe="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxzY3JpcHQ+YWxlcnQoMSk8L3NjcmlwdD48L3N2Zz4=";
 expect(validatedDappDataUri(unsafe)).toBe(undefined);
 expect(validDisplayIconUrl("https://127.0.0.1/x")).toBe(undefined);
 expect(validDisplayIconUrl("https://icon.example.com/image.png")).toBe("https://icon.example.com/image.png");
});
test("retired directory A→B→A response cannot overwrite newest; cache fallback scoped",async()=>{
 let net:NetworkId="mainnet",scope="first";const replies:Array<(v:unknown)=>void>=[];const views:CatalogView[]=[];
 const owner=createScopedCatalogOwner({scope:()=>scope,network:()=>net,now:()=>101,readCached:()=>null,
  load:()=>new Promise(resolve=>replies.push(resolve)),publish:v=>views.push(v)});
 const old=owner.load().catch(()=>[]);await Promise.resolve();
 scope="second";net="testnet";owner.sync();const second=owner.load().catch(()=>[]);await Promise.resolve();
 scope="third";net="mainnet";owner.sync();const latest=owner.load();await Promise.resolve();
 replies[2]!(snapshot("mainnet",[two]));await latest;
 replies[0]!(snapshot("mainnet",[one]));replies[1]!(snapshot("testnet",[one]));await old;await second;
 expect(views.at(-1)?.entries).toEqual([two]);
 expect(views.at(-1)?.scope).toBe("third");
});

test("featured preview accepts only exact live listed apps, preserves ranked order, excludes stale/offline and mismatched destination",()=>{
 const view:CatalogView={scope:"account",network:"mainnet",status:"fresh",entries:[one,two],featured:[two,{...one,url:"https://wallet.example.com/evil"},one],fetchedAtMs:100};
 expect(liveFeaturedDapps(view,true)).toEqual([two,one]);
 expect(liveFeaturedDapps({...view,status:"cached"},true)).toEqual([]);
 expect(liveFeaturedDapps(view,false)).toEqual([]);
 expect(liveFeaturedDapps({...view,featured:[{...one,url:two.url}]},true)).toEqual([]);
});
