import type {AccountAvatarDiskCache} from "./ref/AccountAvatars";
// Independent account-avatar namespace. Keep NSH's 5MB application storage
// budget mostly free for preferences; eviction is oldest save, not user data.
const KEY="fresnica:account-avatars:v1";
const MAX_CACHE_BYTES=1_000_000, MAX_ROWS=64, TTL=7*24*60*60*1000;
type Entry={uri:string;savedAtUnixMs:number};
export interface AvatarStorage {
  getItem(key:string):Promise<string|null>;
  setItem(key:string,value:string):Promise<void>;
  removeItem(key:string):Promise<void>;
}
let tail:Promise<unknown>=Promise.resolve();
function serial<T>(fn:()=>Promise<T>):Promise<T>{
  const result=tail.then(fn,fn);tail=result.catch(()=>undefined);return result;
}
function valid(entry:unknown,now:number):entry is Entry {
  if(!entry||typeof entry!=="object")return false;
  const e=entry as Entry;
  return Number.isSafeInteger(e.savedAtUnixMs)&&e.savedAtUnixMs<=now&&now-e.savedAtUnixMs<TTL&&
    typeof e.uri==="string"&&e.uri.length<=349554&&/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(e.uri);
}
export function createAccountAvatarDiskCache(storage:AvatarStorage,network:string,now=Date.now):AccountAvatarDiskCache{
  let enabled:boolean|undefined,closed=false,generation=0;
  const key=(address:string)=>JSON.stringify([network,address]);
  const active=(epoch:number)=>!closed&&enabled===true&&epoch===generation;
  async function load():Promise<Record<string,Entry>> {
    try{
      const raw=await storage.getItem(KEY);
      if(!raw||raw.length>MAX_CACHE_BYTES)return {};
      const parsed:unknown=JSON.parse(raw);
      if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return {};
      return Object.fromEntries(Object.entries(parsed).filter(([k,v])=>k.length<128&&valid(v,now())).slice(0,MAX_ROWS));
    }catch{return {};}
  }
  async function save(rows:Record<string,Entry>){
    const ordered=Object.entries(rows).sort((a,b)=>b[1].savedAtUnixMs-a[1].savedAtUnixMs).slice(0,MAX_ROWS);
    let serialized=JSON.stringify(Object.fromEntries(ordered));
    while(serialized.length>MAX_CACHE_BYTES&&ordered.length){ordered.pop();serialized=JSON.stringify(Object.fromEntries(ordered));}
    await storage.setItem(KEY,serialized);
  }
  return {
    setEnabled(next){
      if(closed||enabled===next)return;
      enabled=next;generation++;
      // Like the original OFF lease, clearing is ordered even if ON follows
      // before the asynchronous device storage operation has finished.
      if(!next)void serial(()=>storage.removeItem(KEY)).catch(()=>{});
    },
    read(address){
      const epoch=generation;return serial(async()=>{
        if(!active(epoch))return;
        const rows=await load();return active(epoch)?rows[key(address)]:undefined;
      });
    },
    async write(address,uri){
      const epoch=generation;
      await serial(async()=>{
        if(!active(epoch))return;
        const entry={uri,savedAtUnixMs:now()};
        if(!valid(entry,now()))return;
        const rows=await load();if(!active(epoch))return;
        rows[key(address)]=entry;await save(rows);
      }).catch(()=>{});
    },
    async remove(address){
      const epoch=generation;await serial(async()=>{
        if(!active(epoch))return;
        const rows=await load();if(!active(epoch))return;
        delete rows[key(address)];await save(rows);
      }).catch(()=>{});
    },
    close(){closed=true;generation++;enabled=false;},
  };
}
