// Actual SwapScreen with synthetic local wallet and exact deterministic ledger reads.
import {Text,View,cleanup,mount,signal} from 'nsh';
import {SwapScreen} from '../../screens/SwapScreen';
import {FresnicaButton} from '../components';
import {activeTab,homeStack,swapPrefillAsset} from '../../state/navigation';
import {activeHorizonUrl,balanceSnapshot,externalTokenImagesEnabled,importMnemonicWallet,installHeadlessLedgerTransport,network,networkConfig,selectedWallet,stopLedgerReadLifecycle,syncLedgerReadLifecycle,refreshHorizon,type LedgerReadTransport} from '../../state/wallet';
const phrase='abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const sourceIssuer='GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR';
const destIssuer='GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP';
const sourceAsset='USD:'+sourceIssuer,destAsset='USD:'+destIssuer;
const route=['XLM','EUR:GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN'];
function Fixture(){
  const showing=signal(false),preparedAmounts=signal<string[]>([]);let sequence='1',serial=0;
  const streams=new Map<string,Array<object>>();
  const ok=(value:object)=>JSON.stringify({ok:true,...value});
  function snapshot(){
    const native={asset:{kind:'native'},balance:'50',sellingLiabilities:'0',buyingLiabilities:'0'};
    const credit=(issuer:string)=>({asset:{kind:'credit',code:'USD',issuer},balance:'30',limit:'500',sellingLiabilities:'0',buyingLiabilities:'0',isAuthorized:true,isAuthorizedToMaintainLiabilities:false,isClawbackEnabled:false});
    const lines=[native,credit(sourceIssuer),credit(destIssuer)];
    return {exists:true,fromCache:false,fetchedAtMs:Date.now(),sequence,subentryCount:2,numSponsoring:0,numSponsored:0,xlmBalance:'50',assets:[{identity:'XLM',balance:'50',sellingLiabilities:'0'},{identity:sourceAsset,balance:'30',sellingLiabilities:'0'},{identity:destAsset,balance:'30',sellingLiabilities:'0'}],primaryEndpoint:activeHorizonUrl(),servedEndpoint:activeHorizonUrl(),balanceLines:lines,accountState:{address:selectedWallet()?.address,subentryCount:2,numSponsoring:0,numSponsored:0,flags:{authRequired:false,authClawbackEnabled:false},balances:[{kind:'native',balance:'50',sellingLiabilities:'0'},...lines.slice(1).map(line=>({...line,...line.asset}))]}};
  }
  const transport={
    async quoteSwap(net:string,wallet:string,source:string,amount:string,dest:string,bps:number){
      if(net!=='mainnet'||wallet!=='Swap synthetic'||source!==sourceAsset||dest!==destAsset||bps!==100||!['1.25','2'].includes(amount))throw new Error('unexpected fixture quote binding');
      const now=Date.now(),receive=amount==='1.25'?'2.0000000':'3.0000000',minimum=amount==='1.25'?'1.9800000':'2.9700000';
      return JSON.stringify({quoteId:'fixture-quote-'+amount,quotedAtUnixMs:now,expiresAtUnixMs:now+30_000,walletName:wallet,sourceAddress:selectedWallet()?.address,network:net,horizonUrl:activeHorizonUrl(),sourceAsset:source,sourceAmount:amount,destAsset:dest,slippageBps:bps,quotes:[{destinationAmount:receive,destMin:minimum,path:route}]});
    },
    async prepareSwap(net:string,wallet:string,source:string,amount:string,dest:string,minimum:string,path:string,quoteId:string){
      if(net!=='mainnet'||wallet!=='Swap synthetic'||source!==sourceAsset||dest!==destAsset||!['1.25','2'].includes(amount)||minimum!==(amount==='1.25'?'1.9800000':'2.9700000')||path!==JSON.stringify(route)||quoteId!=='fixture-quote-'+amount)throw new Error('unexpected fixture prepare binding');
      preparedAmounts.set([...preparedAmounts(),amount]);
      return JSON.stringify({prepId:'fixture-prep-'+amount,review:{operation:'PathPaymentStrictSend',summary:'OPAQUE NATIVE ENGLISH',source:selectedWallet()?.address,network:net,feeXlm:'0.0000100',expiresAtUnixSeconds:Math.floor(Date.now()/1000)+15}});
    },
    async probeLedgerNode(net:string){return ok({networkPassphrase:net==='mainnet'?'Public Global Stellar Network ; September 2015':'Test SDF Network ; September 2015'});},
    async latestAccountEffect(){return ok({exists:true,token:'1'});},async confirmMissingAccount(){return ok({missing:false});},
    startAccountEffects(){const id=String(++serial);streams.set(id,[{kind:'open'}]);return id;},
    drainAccountEffects(id:string){const active=streams.has(id),events=streams.get(id)??[];if(active)streams.set(id,[]);return JSON.stringify({events,active});},
    stopAccountEffects(id:string){return streams.delete(id);},retireLedgerReads(){streams.clear();return true;},
    async fetchBalances(){return JSON.stringify(snapshot());},async fetchHistory(){return JSON.stringify({exists:true,operations:[],fromCache:false,fetchedAtMs:Date.now()});},
    async fetchOpenOffers(){return '[]';},async fetchClaimableBalances(){return '[]';},async fetchLiquidityPools(){return '[]';},
    async fetchAssetCatalog(){return JSON.stringify({entries:[]});},async fetchOrderBook(){return '{}';},async fetchPairTrades(){return '{}';},async refreshContractToken(){return '{}';},
    getCachedWalletState(){return JSON.stringify({balances:null,history:null,cachedAtMs:null});},listSubmissionJournal(){return '[]';},listPendingTransactions(){return '[]';},async reconcilePendingTransaction(){throw new Error('No fixture submission exists');},
  } as unknown as LedgerReadTransport;
  cleanup(stopLedgerReadLifecycle);
  return <View style={{flex:1}}>
    <If when={!showing()} else={<View style={{flex:1}}>
      <Text>{'Fixture selected address '+selectedWallet()?.address}</Text><Text>{'Fixture endpoint '+activeHorizonUrl()}</Text>
      <Text>{'Fixture sequence '+(balanceSnapshot()?.sequence??'none')}</Text>
      <Text>{'Fixture preparations '+preparedAmounts().join(',')}</Text>
      <FresnicaButton label="Fixture change ledger sequence" compact onPress={()=>{sequence='2';balanceSnapshot.set(snapshot() as unknown as NonNullable<ReturnType<typeof balanceSnapshot>>);}}/>
      <SwapScreen/>
    </View>}>
      <FresnicaButton label="Open funded Swap" onPress={()=>{
        externalTokenImagesEnabled.set(false);installHeadlessLedgerTransport(transport);
        if(!importMnemonicWallet('Swap synthetic',phrase,'long fixture pass','long fixture pass'))throw new Error('fixture import failed');
        networkConfig.set({network:network(),horizonUrl:'https://fixture-swap.example',mainnetWriteEnabled:false});
        activeTab.set('home');homeStack.setRoutes(['home','swap']);swapPrefillAsset.set(sourceAsset);showing.set(true);syncLedgerReadLifecycle();void refreshHorizon({force:true});
      }}/>
    </If>
  </View>;
}
mount(()=> <Fixture/>);
