// Original dd4227b7 useXlmQuote lifecycle, adapted from React/AppState to
// a single NSH owner for Home, Request, and General Settings.
import {isQuoteFresh,XLM_QUOTE_TTL_MS,type FiatCurrency,type XlmQuote} from "../state/valuation";
export type QuoteLifecycleState=Readonly<{quote:XlmQuote|null;busy:boolean;error:boolean}>;
type Context=Readonly<{currency:FiatCurrency;foreground:boolean;active:boolean;available:boolean;clearOnError:boolean}>;
const POLL_MS=60_000;
export function createQuoteLifecycle(deps:{
  load:(currency:FiatCurrency,force:boolean,signal:AbortSignal)=>Promise<XlmQuote>;
  publish:(state:QuoteLifecycleState)=>void;
  now?:()=>number;
}) {
  const now=deps.now??Date.now;
  let context:Context={currency:"USD",foreground:false,active:false,available:false,clearOnError:false};
  let state:QuoteLifecycleState={quote:null,busy:false,error:false};
  let current:AbortController|undefined, inFlight:Promise<XlmQuote|null>|undefined;
  let interval:ReturnType<typeof setInterval>|undefined, expiry:ReturnType<typeof setTimeout>|undefined;
  let stopped=false;
  const eligible=()=>!stopped&&context.foreground&&context.active&&context.available;
  const publish=(next:QuoteLifecycleState)=>{state=Object.freeze(next);deps.publish(state);};
  function clearIntervalOwner(){if(interval!==undefined)clearInterval(interval);interval=undefined;}
  function clearExpiry(){if(expiry!==undefined)clearTimeout(expiry);expiry=undefined;}
  function cancel(){current?.abort();current=undefined;inFlight=undefined;}
  function keepFresh(){
    return isQuoteFresh(state.quote,context.currency,now())?state.quote:null;
  }
  function armExpiry(quote:XlmQuote|null){
    clearExpiry();
    if(!quote)return;
    expiry=setTimeout(()=>{
      expiry=undefined;
      if(state.quote===quote)publish({...state,quote:null});
    },Math.max(0,quote.updatedAt+XLM_QUOTE_TTL_MS-now()));
  }
  function refresh(force=false):Promise<XlmQuote|null> {
    if(!eligible())return Promise.resolve(null);
    if(!force&&inFlight)return inFlight;
    cancel();
    const owner=new AbortController();current=owner;
    const currency=context.currency;
    let cancelWait!:()=>void;
    const aborted=new Promise<never>((_,reject)=>{cancelWait=()=>reject(new Error("quote-cancelled"));owner.signal.addEventListener("abort",cancelWait,{once:true});});
    const timeout=setTimeout(()=>owner.abort(),8000);
    publish({...state,quote:keepFresh(),busy:true,error:false});
    const run=(async()=>{
      try{
        const quote=await Promise.race([deps.load(currency,force,owner.signal),aborted]);
        if(current!==owner||owner.signal.aborted||!eligible()||context.currency!==currency)return null;
        if(!isQuoteFresh(quote,currency,now())||quote.source!=="CoinGecko"||(!/^[0-9]{1,7}\.[0-9]{8}$/.test(quote.rate)||Number(quote.rate)<=0))throw new Error("quote-unavailable");
        publish({quote,busy:false,error:false});armExpiry(quote);return quote;
      }catch{
        if(current===owner&&eligible()){
          const quote=context.clearOnError?null:keepFresh();
          publish({quote,busy:false,error:true});armExpiry(quote);
        }
        return null;
      }finally{
        clearTimeout(timeout);owner.signal.removeEventListener("abort",cancelWait);
        if(current===owner){
          current=undefined;inFlight=undefined;
          if(state.busy)publish({...state,quote:keepFresh(),busy:false,error:true});
        }
      }
    })();
    inFlight=run;return run;
  }
  function update(next:Context){
    stopped=false;
    const same=Object.keys(next).every(key=>next[key as keyof Context]===context[key as keyof Context]);
    if(same)return;
    const currencyChanged=next.currency!==context.currency,consumerChanged=next.clearOnError!==context.clearOnError,wasEligible=eligible(),wasForeground=context.foreground;
    context=next;
    if(currencyChanged||!context.foreground||!context.available){
      cancel();clearExpiry();publish({quote:null,busy:false,error:false});
    }else if(!eligible()&&wasEligible){
      cancel();publish({...state,quote:keepFresh(),busy:false});
    }
    if(!eligible()){clearIntervalOwner();return;}
    if(currencyChanged||consumerChanged||!wasEligible||!wasForeground){
      clearIntervalOwner();void refresh(false);
      interval=setInterval(()=>{void refresh(false);},POLL_MS);
    }
  }
  return {update,refresh,snapshot:()=>state,close(){
    stopped=true;cancel();clearIntervalOwner();clearExpiry();context={...context,foreground:false,active:false,available:false};publish({quote:null,busy:false,error:false});
  }};
}
