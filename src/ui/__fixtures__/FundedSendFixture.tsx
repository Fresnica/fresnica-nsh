// Synthetic account + Horizon transport for actual Send screen interaction.
import { cleanup, mount, View, signal } from "nsh";
import { SendScreen } from "../../screens/SendScreen";
import { FresnicaButton } from "../components";
import {
  activeHorizonUrl, addContact, importMnemonicWallet, installHeadlessLedgerTransport,
  selectedWallet, stopLedgerReadLifecycle, type LedgerReadTransport,
} from "../../state/wallet";
import { navigateToSend } from "../../state/navigation";
const address="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const other="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const phrase="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
function Fixture() {
  const showing=signal(false);
  const ok=(data:object)=>JSON.stringify({ok:true,...data});
  const transport:LedgerReadTransport={
    async probeLedgerNode(net){return ok({networkPassphrase:net==="mainnet"?"Public Global Stellar Network ; September 2015":"Test SDF Network ; September 2015"});},
    async latestAccountEffect(){return ok({exists:true,token:"1"});},
    async confirmMissingAccount(){return ok({missing:false});},
    startAccountEffects(){return "fixture";}, drainAccountEffects(){return JSON.stringify({events:[{kind:"open"}],active:true});},
    stopAccountEffects(){return true;},retireLedgerReads(){return true;},
    async fetchBalances(){
      const account=selectedWallet()?.address;
      const endpoint=activeHorizonUrl().replace(/\/$/,"");
      return JSON.stringify({exists:true,fromCache:false,fetchedAtMs:Date.now(),sequence:"1",subentryCount:0,numSponsoring:0,numSponsored:0,
        xlmBalance:"50",assets:[{identity:"XLM",balance:"50",sellingLiabilities:"0"}],
        primaryEndpoint:endpoint,servedEndpoint:endpoint,balanceLines:[{asset:{kind:"native"},balance:"50",sellingLiabilities:"0",buyingLiabilities:"0"}],accountState:{address:account,subentryCount:0,numSponsoring:0,numSponsored:0,
          flags:{authRequired:false,authClawbackEnabled:false},balances:[{kind:"native",balance:"50",sellingLiabilities:"0"}]}});
    },
    async fetchHistory(){return JSON.stringify({exists:true,operations:[],fromCache:false,fetchedAtMs:Date.now()});},
    async fetchOpenOffers(){return "[]";},async fetchClaimableBalances(){return "[]";},async fetchLiquidityPools(){return "[]";},
    async fetchAssetCatalog(){return JSON.stringify({entries:[]});},async fetchOrderBook(){return "{}";},async fetchPairTrades(){return "{}";},
    async refreshContractToken(){return "{}";},getCachedWalletState(){return JSON.stringify({balances:null,history:null,cachedAtMs:null});},
    listSubmissionJournal(){return "[]";},listPendingTransactions(){return "[]";},async reconcilePendingTransaction(){throw new Error("not used");},
  };
  cleanup(stopLedgerReadLifecycle);
  return <View style={{flex:1}}>
    <If when={!showing()} else={<SendScreen/>}>
      <FresnicaButton label="Open funded Send" onPress={()=>{
        installHeadlessLedgerTransport(transport);
        if(!importMnemonicWallet("Funded synthetic",phrase,"long fixture pass","long fixture pass"))throw new Error("fixture import failed");
        if(!addContact("Invoice Contact",address,"42","id") || !addContact("Plain Contact",other,"","none"))throw new Error("fixture contact failed");
        navigateToSend();showing.set(true);
      }}/>
    </If>
  </View>;
}
mount(()=> <Fixture/>);
