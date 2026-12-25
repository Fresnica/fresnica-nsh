// Thin NSH adapters for ref-mobile dd4227b7 catalog/recent/favorite identity.
// All listings and saved apps remain public display candidates, never grants.
import type { DappCatalogItem,NetworkId } from "../types";
import type { DappCatalogEntry } from "./ref/dappCatalog";
import { filterCatalogEntries, uniqueCatalogEntriesByOrigin, listedFeaturedEntries } from "./ref/dappCatalog";
import { normalizeDappCatalogCache,DAPP_CATALOG_CACHE_VERSION } from "./ref/dappCatalogCache";
import { normalizeUntrustedDappUrl,readPublicDappNavigation } from "./ref/externalDappUrl";
import { safePublicHttpsUrl } from "./ref/safePublicHttpsUrl";
import {normalizePublicDappDetail,type PublicDappDetail} from "./ref/dappDetails";
import {validateDappSvg} from "./ref/validateDappSvg";
import { DAPP_RECENT_LIMIT,isDappRecentOrigins } from "./ref/dappRecentHistory";
export type SavedDapp = Readonly<{catalogId:string;key:string;origin:string;title?:string;launchUrl:string}>;
export type DappFavorites = Record<NetworkId,readonly SavedDapp[]>;
export type DappRecents = Record<NetworkId,readonly string[]>;
export const emptyDappFavorites=():DappFavorites=>({mainnet:[],testnet:[]});
export const emptyDappRecents=():DappRecents=>({mainnet:[],testnet:[]});
function asEntry(row:DappCatalogItem):DappCatalogEntry{
 return {id:row.id,title:row.name,description:row.description,category:row.category,websiteUrl:row.url,iconUrl:row.iconUrl??undefined};
}
function asRow(entry:DappCatalogEntry):DappCatalogItem{
 return {id:entry.id,name:entry.title,description:entry.description,category:entry.category,url:entry.websiteUrl,
   origin:normalizeUntrustedDappUrl(entry.websiteUrl).origin,iconUrl:entry.iconUrl};
}
export type CatalogSnapshot=Readonly<{network:NetworkId;entries:readonly DappCatalogItem[];featured:readonly DappCatalogItem[];
 fetchedAtMs:number;fromCache:boolean;stale:boolean}>;
export function decodeCatalogSnapshot(raw:unknown,network:NetworkId):CatalogSnapshot{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("dapp-catalog-invalid");
 const row=raw as Record<string,unknown>;
 if(row.network!==network||!Array.isArray(row.entries)||typeof row.fetchedAtMs!=="number"||row.fetchedAtMs<=0||
   typeof row.fromCache!=="boolean"||typeof row.stale!=="boolean"||row.fromCache&&!row.stale)
   throw new Error("dapp-catalog-invalid");
 // A listing's asserted origin is not authority. Derive from the exact
 // normalized website URL and reject mismatched native metadata.
 const entries=(items:unknown[])=>items.map(item=>{
   if(!item||typeof item!=="object")throw new Error("dapp-catalog-invalid");
   const value=item as DappCatalogItem;
   if(typeof value.url!=="string"||!/^https:\/\//i.test(value.url)||value.origin!==normalizeUntrustedDappUrl(value.url).origin)
     throw new Error("dapp-catalog-origin-mismatch");
   return asEntry(value);
 });
 const normalized=normalizeDappCatalogCache({schemaVersion:DAPP_CATALOG_CACHE_VERSION,networkId:network,
   savedAtUnixMs:row.fetchedAtMs,entries:entries(row.entries),
   ...(Array.isArray(row.featured)?{featured:entries(row.featured)}:{})},network);
 if(!normalized)throw new Error("dapp-catalog-invalid");
 return {network,entries:normalized.entries.map(asRow),featured:(normalized.featured??[]).map(asRow),
   fetchedAtMs:normalized.savedAtUnixMs,fromCache:row.fromCache,stale:row.stale};
}
export function filterDappRows(rows:readonly DappCatalogItem[],category:string|undefined,query:string):DappCatalogItem[]{
 const matching=new Set(filterCatalogEntries(rows.map(asEntry),category,query).map(row=>row.id));
 return rows.filter(row=>matching.has(row.id));
}
/** Original recommendation eligibility; only live non-stale directory rows.
 * The featured payload may rank existing rows, never invent/retarget one. */
export function liveFeaturedDapps(view:CatalogView,online:boolean):DappCatalogItem[]{
 if(!online||view.status!=="fresh")return [];
 const ids=listedFeaturedEntries(view.entries.map(asEntry),view.featured.map(asEntry)).map(entry=>entry.id);
 return ids.flatMap(id=>{const row=view.entries.find(item=>item.id===id);return row?[row]:[];});
}
export function uniqueDappByOrigin(rows:readonly DappCatalogItem[],origin:string):DappCatalogItem|undefined{
 const entry=uniqueCatalogEntriesByOrigin(rows.map(asEntry)).get(origin);
 return entry?rows.find(row=>row.id===entry.id):undefined;
}
/** Original savedCatalogApp identity, adapted to native naming. */
export function savedCatalogDapp(row:DappCatalogItem):SavedDapp|undefined{
 try{
   const target=normalizeUntrustedDappUrl(row.url);
   if(!row.id||row.id.length>128||target.origin!==row.origin)return;
   const [launchUrl]=target.url.split(/[?#]/u,1);
   return {catalogId:row.id,key:JSON.stringify([row.id,target.origin]),origin:target.origin,title:row.name,launchUrl};
 }catch{return;}
}
function validSaved(value:unknown):SavedDapp|undefined{
 if(!value||typeof value!=="object"||Array.isArray(value))return;
 const row=value as SavedDapp;
 if(typeof row.catalogId!=="string"||row.catalogId.length>256||!row.catalogId||typeof row.launchUrl!=="string"||
  /[?#]/u.test(row.launchUrl)||typeof row.origin!=="string"||row.key!==JSON.stringify([row.catalogId,row.origin])||
  (row.title!==undefined&&(typeof row.title!=="string"||row.title.length>128)))return;
 const launch=readPublicDappNavigation(row.launchUrl);
 if(!launch||launch.origin!==row.origin||launch.url!==row.launchUrl)return;
 return {catalogId:row.catalogId,key:row.key,origin:row.origin,title:row.title,launchUrl:row.launchUrl};
}
export function normalizeFavorites(value:unknown):DappFavorites{
 const result=emptyDappFavorites();
 if(!value||typeof value!=="object"||Array.isArray(value))return result;
 for(const network of ["mainnet","testnet"] as const){
   const rows=(value as Record<string,unknown>)[network];
   if(!Array.isArray(rows))continue;
   const seen=new Set<string>();
   result[network]=rows.slice(0,500).flatMap(raw=>{
     const item=validSaved(raw);if(!item||seen.has(item.key))return [];seen.add(item.key);return [item];
   });
 }
 return result;
}
export function normalizeRecents(value:unknown):DappRecents{
 const result=emptyDappRecents();
 if(!value||typeof value!=="object"||Array.isArray(value))return result;
 for(const network of ["mainnet","testnet"] as const){
   const origins=(value as Record<string,unknown>)[network];
   if(isDappRecentOrigins(origins))result[network]=[...origins];
 }
 return result;
}
export function migrateLegacyOrigins(value:unknown,limit=DAPP_RECENT_LIMIT):string[]{
 if(!Array.isArray(value))return [];
 const origins=new Set<string>();
 for(const url of value){if(typeof url!=="string")continue;
   const origin=readPublicDappNavigation(url)?.origin;
   if(origin)origins.add(origin);
   if(origins.size>=limit)break;
 }
 return [...origins];
}
export function migrateLegacyFavorites(value:unknown):SavedDapp[]{
 // Legacy URL-only state has no trustworthy catalog id or advertised path.
 // Preserve public origins as unreviewed legacy entries, never reinterpret a
 // sensitive path/query or infer that it points to a specific catalog app.
 return migrateLegacyOrigins(value,500).map(origin=>{
   const catalogId="legacy:"+origin;
   return {catalogId,origin,key:JSON.stringify([catalogId,origin]),launchUrl:origin+"/"};
 });
}
export function toggleSavedDapp(rows:readonly SavedDapp[],item:SavedDapp):readonly SavedDapp[]{
 const valid=validSaved(item);if(!valid)return rows;
 return rows.some(row=>row.key===item.key)?rows.filter(row=>row.key!==item.key):[valid,...rows].slice(0,500);
}
/** Display icon candidates from exact identity only. No first-origin guessing. */
export function savedDappListing(saved:SavedDapp,rows:readonly DappCatalogItem[]):DappCatalogItem|undefined{
 return rows.find(row=>row.id===saved.catalogId&&row.origin===saved.origin);
}
export function validDisplayIconUrl(value:unknown):string|undefined {return safePublicHttpsUrl(value);}
const base64Alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeAsciiBase64(body:string):string|undefined{
 if(body.length>88_000||body.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(body))return;
 let output="";
 for(let i=0;i<body.length;i+=4){
   const a=base64Alphabet.indexOf(body[i]!),b=base64Alphabet.indexOf(body[i+1]!);
   const c=body[i+2]==="="?0:base64Alphabet.indexOf(body[i+2]!);
   const d=body[i+3]==="="?0:base64Alphabet.indexOf(body[i+3]!);
   if(a<0||b<0||c<0||d<0||body[i+2]==="="&&body[i+3]!=="=")return;
   const bytes=[(a<<2)|(b>>4),((b&15)<<4)|(c>>2),((c&3)<<6)|d];
   const count=body[i+2]==="="?1:body[i+3]==="="?2:3;
   for(let j=0;j<count;j++){if(bytes[j]!>127)return;output+=String.fromCharCode(bytes[j]!);}
 }
 return output;
}
function encodeAsciiBase64(value:string):string{
 let output="";
 for(let i=0;i<value.length;i+=3){
   const a=value.charCodeAt(i),b=i+1<value.length?value.charCodeAt(i+1):0,c=i+2<value.length?value.charCodeAt(i+2):0;
   output+=base64Alphabet[a>>2]+base64Alphabet[((a&3)<<4)|(b>>4)]+
     (i+1<value.length?base64Alphabet[((b&15)<<2)|(c>>6)]:"=")+(i+2<value.length?base64Alphabet[c&63]:"=");
 }
 return output;
}
export function validatedDappDataUri(value:unknown):string|undefined{
 if(typeof value!=="string"||value.length>1_000_000)return;
 const match=/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(value);
 if(!match)return;
 if(match[1]!=="svg+xml")return value;
 const source=decodeAsciiBase64(match[2]!);
 const canonical=source&&validateDappSvg(source);
 // NSH Image already consumes base64 data URIs. Only canonical static
 // geometry (exact original validator), never original downloaded SVG,
 // crosses the renderer boundary. Native never writes SVG to disk.
 return canonical?"data:image/svg+xml;base64,"+encodeAsciiBase64(canonical):undefined;
}

export type CatalogView=Readonly<{scope:string;network:NetworkId;status:"loading"|"fresh"|"cached"|"failed"|"idle";
 entries:readonly DappCatalogItem[];featured:readonly DappCatalogItem[];fetchedAtMs?:number}>;
export const emptyCatalogView=(scope:string,network:NetworkId):CatalogView=>({scope,network,status:"idle",entries:[],featured:[]});
/** A single generation-aware owner. A stale response may not publish after A→B→A or a new request. */
export function createScopedCatalogOwner(input:{
 scope:()=>string;network:()=>NetworkId;now:()=>number;
 readCached:(network:NetworkId)=>unknown;
 load:(network:NetworkId)=>Promise<unknown>;
 publish:(view:CatalogView)=>void;
}){
 let seq=0;
 let view=emptyCatalogView("",input.network());
 let pending:{scope:string;request:Promise<readonly DappCatalogItem[]>}|undefined;
 const publish=(next:CatalogView)=>{view=next;input.publish(next);};
 function sync(){
   const scope=input.scope(),network=input.network();
   if(view.scope===scope&&view.network===network)return;
   seq++;pending=undefined;
   const initial=emptyCatalogView(scope,network);
   let cached:CatalogSnapshot|undefined;
   try{const raw=input.readCached(network);if(raw)cached=decodeCatalogSnapshot(raw,network);}catch{}
   publish(cached?{...initial,status:"cached",entries:cached.entries,featured:cached.featured,fetchedAtMs:cached.fetchedAtMs}:initial);
 }
 async function load(force=false):Promise<readonly DappCatalogItem[]>{
   sync();const scope=input.scope(),network=input.network();
   if(pending?.scope===scope)return pending.request;
   if(!force&&view.status==="fresh"&&view.fetchedAtMs!==undefined&&input.now()>=view.fetchedAtMs&&input.now()-view.fetchedAtMs<=300000)return view.entries;
   const ticket=++seq,previous=view;
   publish({...previous,status:"loading"});
   const current=()=>ticket===seq&&scope===input.scope()&&network===input.network();
   const request=Promise.resolve().then(async()=>{
     try{
       const snapshot=decodeCatalogSnapshot(await input.load(network),network);
       if(!current())throw new Error("dapp-catalog-retired");
       publish({scope,network,status:snapshot.stale?"cached":"fresh",entries:snapshot.entries,featured:snapshot.featured,fetchedAtMs:snapshot.fetchedAtMs});
       return snapshot.entries;
     }catch(error){
       if(!current())throw new Error("dapp-catalog-retired");
       if(previous.fetchedAtMs!==undefined){publish({...previous,status:"cached"});return previous.entries;}
       publish({...emptyCatalogView(scope,network),status:"failed"});throw error;
     }finally{if(pending?.request===request)pending=undefined;}
   });
   pending={scope,request};return request;
 }
 return {sync,load,retire(){seq++;pending=undefined;publish(emptyCatalogView("",input.network()));}};
}

/** Detail is display only; never replace the exact directory launch or grant. */
export function decodeDappDetail(raw:unknown,network:NetworkId,row:DappCatalogItem):{detail:PublicDappDetail;stale:boolean;fetchedAtMs:number}|undefined{
 if(!raw||typeof raw!=="object")return;
 const snap=raw as Record<string,unknown>;
 if(snap.network!==network||typeof snap.stale!=="boolean"||typeof snap.fetchedAtMs!=="number"||!Number.isSafeInteger(snap.fetchedAtMs)||snap.fetchedAtMs<=0)return;
 const detail=normalizePublicDappDetail(snap.detail,network==="mainnet"?"stellar-mainnet":"stellar-testnet",row.id);
 if(!detail||detail.websiteUrl!==normalizeUntrustedDappUrl(row.url).url)return;
 return {detail,stale:snap.stale,fetchedAtMs:snap.fetchedAtMs};
}
