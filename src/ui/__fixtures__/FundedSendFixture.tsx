// Synthetic account + Horizon transport for actual Send screen interaction.
import { cleanup, mount, Text, View, signal } from "nsh";
import { SendScreen } from "../../screens/SendScreen";
import { FresnicaButton } from "../components";
import {
  activeHorizonUrl, addContact, appLocked, balanceSnapshot, deriveHdWallet, importMnemonicWallet, installHeadlessLedgerTransport,
  networkConfig, selectWallet,
  selectedWallet, stopLedgerReadLifecycle, type LedgerReadTransport,
} from "../../state/wallet";
import { RequestDeepLinkSheet } from "../RequestDeepLinkSheet";
import { initDeepLinkListener, syncDeepLinkLifecycle } from "../../state/deepLink";
import { navigateToSend } from "../../state/navigation";
const address="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const other="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const phrase="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
function Fixture() {
  const showing=signal(false),checks=signal(0);
  let creditOnly=false,heldAvailability=false;const availabilityResolvers:Array<()=>void>=[];
  let rejectRecheck=false;const candidateChecks=new Map<string,number>();
  const ok=(data:object)=>JSON.stringify({ok:true,...data});
  const transport:LedgerReadTransport={
    async probeLedgerNode(net){return ok({networkPassphrase:net==="mainnet"?"Public Global Stellar Network ; September 2015":"Test SDF Network ; September 2015"});},
    async latestAccountEffect(){return ok({exists:true,token:"1"});},
    async confirmMissingAccount(){return ok({missing:false});},
    startAccountEffects(){return "fixture";}, drainAccountEffects(){return JSON.stringify({events:[{kind:"open"}],active:true});},
    stopAccountEffects(){return true;},retireLedgerReads(){return true;},
    async fetchSendAvailability(net,wallet,source,asset){
      if(heldAvailability)await new Promise<void>(resolve=>availabilityResolvers.push(resolve));
      const fallback=creditOnly && wallet!=="Alternate synthetic" && asset==="XLM";
      return JSON.stringify({network:net,walletName:wallet,source,asset,fallback:fallback?"USD:"+other:null,maxAmount:fallback?"0":wallet==="Alternate synthetic"?"78.99999":"48.99999",
        canPayFee:true,feeStroops:100,baseReserveStroops:5_000_000,fetchedAtMs:Date.now()});
    },
    async checkRequestPayer(_net,wallet){
      checks.set(checks()+1);
      const count=(candidateChecks.get(wallet)??0)+1;candidateChecks.set(wallet,count);
      return rejectRecheck&&wallet==="Alternate synthetic"&&count>1?"ineligible":"eligible";
    },
    async fetchBalances(){
      const account=selectedWallet()?.address;
      const endpoint=activeHorizonUrl().replace(/\/$/,"");
      return JSON.stringify({exists:true,fromCache:false,fetchedAtMs:Date.now(),sequence:"1",subentryCount:0,numSponsoring:0,numSponsored:0,
        xlmBalance:selectedWallet()?.name==="Alternate synthetic"?"80":"50",assets:[{identity:"XLM",balance:selectedWallet()?.name==="Alternate synthetic"?"80":"50",sellingLiabilities:"0"}],
        primaryEndpoint:endpoint,servedEndpoint:endpoint,balanceLines:[{asset:{kind:"native"},balance:"50",sellingLiabilities:"0",buyingLiabilities:"0"}],accountState:{address:account,subentryCount:0,numSponsoring:0,numSponsored:0,
          flags:{authRequired:false,authClawbackEnabled:false},balances:[{kind:"native",balance:"50",sellingLiabilities:"0"}]}});
    },
    async fetchHistory(){return JSON.stringify({exists:true,operations:[],fromCache:false,fetchedAtMs:Date.now()});},
    async fetchOpenOffers(){return "[]";},async fetchClaimableBalances(){return "[]";},async fetchLiquidityPools(){return "[]";},
    async fetchAssetCatalog(){return JSON.stringify({entries:[]});},async fetchOrderBook(){return "{}";},async fetchPairTrades(){return "{}";},
    async refreshContractToken(){return "{}";},getCachedWalletState(){return JSON.stringify({balances:null,history:null,cachedAtMs:null});},
    listSubmissionJournal(){return "[]";},listPendingTransactions(){return "[]";},async reconcilePendingTransaction(){throw new Error("not used");},
  };
  let stop:(()=>void)|undefined;
  cleanup(()=>{stop?.();stopLedgerReadLifecycle();});
  return <View style={{flex:1}}>
    <If when={showing()}>
      <View style={{flexDirection:"row"}}>
        <FresnicaButton label="Fixture lock" compact={true} onPress={()=>{appLocked.set(true);syncDeepLinkLifecycle();}}/>
        <FresnicaButton label="Fixture unlock" compact={true} onPress={()=>{appLocked.set(false);syncDeepLinkLifecycle();}}/>
      </View>
      <View style={{flexDirection:"row"}}>
        <FresnicaButton label="Fixture switch account" compact={true} onPress={()=>{selectWallet("Alternate synthetic");syncDeepLinkLifecycle();}}/>
        <FresnicaButton label="Fixture switch node" compact={true} onPress={()=>{networkConfig.set({...networkConfig()!,horizonUrl:"https://fixture-new.example"});syncDeepLinkLifecycle();}}/>
      </View>
      <FresnicaButton label="Only credit available" compact={true} onPress={()=>{creditOnly=true;}}/>
      <FresnicaButton label="Fixture reject recheck" compact={true} onPress={()=>{candidateChecks.clear();rejectRecheck=true;}}/>
      <View style={{flexDirection:"row"}}>
        <FresnicaButton label="Hold availability" compact={true} onPress={()=>{heldAvailability=true;}}/>
        <FresnicaButton label="Release availability" compact={true} onPress={()=>{heldAvailability=false;for(const resolve of availabilityResolvers.splice(0))resolve();}}/>
      </View>
      <Text>{`Fixture selected ${selectedWallet()?.name??"none"}`}</Text>
      <Text>{`Fixture balance ${balanceSnapshot()?.xlmBalance??"none"}`}</Text>
      <Text>{`Fixture checks ${checks()}`}</Text>
      <RequestDeepLinkSheet/>
    </If>
    <If when={!showing()} else={<SendScreen/>}>
      <FresnicaButton label="Open funded Send" onPress={()=>{
        installHeadlessLedgerTransport(transport);
        if(!importMnemonicWallet("Funded synthetic",phrase,"long fixture pass","long fixture pass"))throw new Error("fixture import failed");
        deriveHdWallet("Alternate synthetic",1,"long fixture pass",selectedWallet()??undefined);selectWallet("Funded synthetic");
        if(!addContact("Invoice Contact",address,"42","id") || !addContact("Plain Contact",other,"","none"))throw new Error("fixture contact failed");
        navigateToSend();showing.set(true);stop=initDeepLinkListener();
      }}/>
    </If>
  </View>;
}
mount(()=> <Fixture/>);
