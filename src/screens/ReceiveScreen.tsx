import { Scroll, Clipboard, Image, Text, View, computed, effect, cleanup, lifecycle, signal } from "nsh";
import { FresnicaQr } from "fresnica/native";
import { Share } from "nsh-extra";
import { t } from "../i18n";
import { globalScannerOpen, homeStack, requestInitialScan } from "../state/navigation";
import {
  appLocked, appTheme, balanceSnapshot, fiatCurrency, freshXlmQuote, getBridge,
  ledgerReadScopeKey, network, refreshHorizon, requestFiatQuoteActive, storagePersistent, selectedWallet, shortAddress,
  walletDisplayName,
} from "../state/wallet";
import { xlmAmountFromFiat, XLM_QUOTE_TTL_MS, type FiatCurrency, type XlmQuote } from "../state/valuation";
import { receiveAssetChoices, requestAssetKey, buildRequestDraftUri } from "../core/ref/requestProductFlow";
import { PUBLIC_NETWORK_PASSPHRASE } from "../core/ref/requestUri";
import type { StellarPaymentAsset, StellarPaymentMemo } from "../core/ref/stellarTypes";
import {
  AccountAvatar, AmountHeroBox, FieldInput, FresnicaButton, FresnicaCard,
  SegmentedControl, SubpageHeader, BottomSheet, GroupedCard, ListRow, TokenAvatar, StickyBottomBar,
} from "../ui/components";

const XLM:StellarPaymentAsset=Object.freeze({kind:"native"});
const MEMOS=["none","text","id","hash","return"] as const;
type MemoType=typeof MEMOS[number];
type FiatDraft=Readonly<{scope:string;currency:FiatCurrency;text:string;quote?:XlmQuote}>;
const TESTNET_PASSPHRASE="Test SDF Network ; September 2015";
const MAX_REQUEST_QR_BYTES=2953; // exact original request preview bound
const assetLabel=(asset:StellarPaymentAsset)=>asset.kind==="native"?"XLM":asset.code;

function errorMessage(error:unknown) {
  switch(error instanceof Error?error.message:""){
    case "request-invalid-amount":return t("request.error.amount");
    case "request-invalid-memo":case "request-memo-hash-invalid":return t("request.error.memo");
    case "request-sensitive-input":return t("request.error.sensitive");
    case "request-message-too-long":return t("request.error.message");
    case "request-network-mismatch":return t("request.error.network");
    case "request-asset-not-receivable":return t("request.error.asset");
    case "request-requires-classic-account":return t("request.error.account");
    default:return t("request.error.invalid");
  }
}
const validClassic=(address:string)=>{
  try {const info=JSON.parse(getBridge().parseAccount(address));return info.kind==="classic"&&info.address===address;}
  catch{return false;}
};

export function ReceiveScreen() {
  const amountMode=signal<"open"|"fixed">("open"), amount=signal("");
  const chosenAsset=signal<StellarPaymentAsset>(XLM), assetPicker=signal(false), memoPicker=signal(false);
  const memoType=signal<MemoType>("none"),memo=signal(""),message=signal("");
  const fiatDraft=signal<FiatDraft|undefined>(undefined);
  const preview=signal<{scope:string;uri:string}|null>(null);
  const busy=signal(false);
  const feedback=signal<string|null>(null);
  const outputError=signal<string|null>(null);
  const active=()=>!appLocked()&&lifecycle()==="active"&&homeStack.routes().at(-1)==="request";
  const account=()=>{
    const wallet=selectedWallet();
    return wallet?{id:wallet.name,address:wallet.address,networkId:network(),identityKind:"classic" as const,hidden:wallet.hidden}:undefined;
  };
  const choices=computed(()=>{
    const a=account(), snapshot=balanceSnapshot();
    if(!a||!snapshot||snapshot.fromCache)return {assets:[XLM] as readonly StellarPaymentAsset[],warning:true};
    try{
      const result=snapshot.exists&&snapshot.accountState
        ? {status:"active" as const,account:snapshot.accountState}
        : !snapshot.exists ? {status:"inactive" as const,address:a.address}:undefined;
      if(!result)return {assets:[XLM] as readonly StellarPaymentAsset[],warning:true};
      return {assets:receiveAssetChoices(a,network(),result),warning:false};
    }catch{return {assets:[XLM] as readonly StellarPaymentAsset[],warning:true};}
  });
  const fiatScope=()=>JSON.stringify([ledgerReadScopeKey(),fiatCurrency()]);
  const fiatAvailable=()=>network()==="mainnet"&&chosenAsset().kind==="native"&&amountMode()==="fixed";
  const editingFiat=computed(()=>{
    const draft=fiatDraft();
    return active()&&fiatAvailable()&&draft?.scope===fiatScope()?draft:undefined;
  });
  const previewXlm=computed(()=>{const draft=editingFiat();return draft?.quote?xlmAmountFromFiat(draft.text,draft.quote,draft.currency):undefined;});
  const projection=computed((): {uri?:string;error?:string}=>{
    const a=account();
    if(!a||editingFiat()||fiatDraft()||!active())return {};
    try {
      return {uri:buildRequestDraftUri({gateway:{isClassicAccountAddress:validClassic},network:{
        id:network(),networkPassphrase:network()==="mainnet"?PUBLIC_NETWORK_PASSPHRASE:TESTNET_PASSPHRASE,
      }},a,{
        asset:chosenAsset(),...(amountMode()==="fixed"?{amount:amount()}:{}),
        ...(memoType()!=="none"?{memo:{type:memoType(),value:memo()} as StellarPaymentMemo}:{}),
        ...(message().length?{message:message()}:{}),
      },choices().assets)};
    } catch(error){return {error:errorMessage(error)};}
  });
  effect(()=>{queueMicrotask(()=>requestFiatQuoteActive.set(active()&&fiatAvailable()));active();fiatAvailable();});
  cleanup(()=>requestFiatQuoteActive.set(false));
  const visiblePreview=()=>{const p=preview();return active()&&p&&p.scope===ledgerReadScopeKey()&&projection().uri===p.uri?p:null;};
  const qrResult=computed(()=>{
    const p=visiblePreview();if(!p)return {uri:"",tooLong:false};
    if(p.uri.length>MAX_REQUEST_QR_BYTES)return {uri:"",tooLong:true};
    try{return {uri:FresnicaQr.generateSvgDataUri(p.uri,220),tooLong:false};}
    catch{return {uri:"",tooLong:false};}
  });
  const clearFeedback=()=>{feedback.set(null);outputError.set(null);preview.set(null);};
  const closeFiat=()=>{fiatDraft.set(undefined);clearFeedback();};
  let priorScope:string|undefined;
  effect(()=>{
    const scope=ledgerReadScopeKey(),isActive=active();
    if(scope!==priorScope){
      priorScope=scope;
      queueMicrotask(()=>{
        if(scope!==ledgerReadScopeKey())return;
        // Source, network and node changed: a new Receive form, never a
        // silently re-targeted public URI.
        amountMode.set("open");amount.set("");memoType.set("none");memo.set("");message.set("");chosenAsset.set(XLM);
        closeFiat();assetPicker.set(false);memoPicker.set(false);
        if(isActive&&storagePersistent())void refreshHorizon({force:true});
      });
    }
    if(!isActive)queueMicrotask(()=>{if(!active()){preview.set(null);closeFiat();assetPicker.set(false);memoPicker.set(false);}});
  });
  effect(()=>{
    const draft=fiatDraft(),scope=fiatScope(),available=fiatAvailable();
    if(draft&&(draft.scope!==scope||!available))queueMicrotask(()=>{if(fiatDraft()===draft)closeFiat();});
    if(!draft?.quote)return;
    const q=draft.quote;
    const timer=setTimeout(()=>{
      const current=fiatDraft();
      if(current?.quote===q)fiatDraft.set({...current,quote:undefined});
    },Math.max(0,q.updatedAt+XLM_QUOTE_TTL_MS-Date.now()));
    return ()=>clearTimeout(timer);
  });
  effect(()=>{
    const p=preview();
    if(p&&!visiblePreview())queueMicrotask(()=>{if(preview()===p&&!visiblePreview())preview.set(null);});
  });
  effect(()=>{
    if(requestInitialScan())queueMicrotask(()=>{requestInitialScan.set(false);globalScannerOpen.set(true);});
  });
  const runOutput=async(kind:"copy"|"share")=>{
    const p=visiblePreview();
    if(!p||busy())return;
    busy.set(true);feedback.set(null);outputError.set(null);
    try{
      if(kind==="copy")await Clipboard.writeText(p.uri);
      else await Share.show({title:t("receive.shareTitle"),text:p.uri});
      if(visiblePreview()===p)feedback.set(t(kind==="copy"?"request.status.copied":"request.status.shared"));
    }catch{if(visiblePreview()===p)outputError.set(t(kind==="copy"?"request.error.copy":"request.error.share"));}
    finally{busy.set(false);}
  };
  return (
    <View style={{flex:1,backgroundColor:appTheme().colors.background}}>
      <SubpageHeader title={t("home.receive")} onBack={()=>homeStack.pop()}/>
      <Scroll style={{flex:1}}>
        <View style={{padding:16,paddingBottom:28,gap:14}}>
          <If when={selectedWallet()}>{w=><FresnicaCard padding={12}>
            <View style={{flexDirection:"row",alignItems:"center",gap:12}}>
              <AccountAvatar address={w().address} size={40}/>
              <View style={{flex:1,gap:2}}>
                <Text style={{fontSize:15,fontWeight:"700",color:appTheme().colors.textPrimary}}>{walletDisplayName(w())}</Text>
                <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{shortAddress(w().address)} · {network()==="mainnet"?t("network.mainnetFull"):t("network.testnetFull")}</Text>
              </View>
            </View>
          </FresnicaCard>}</If>
          <GroupedCard>
            <ListRow title={t("request.asset")} value={assetLabel(chosenAsset())}
              subtitle={chosenAsset().kind==="credit"?shortAddress((chosenAsset() as {issuer:string}).issuer):undefined}
              leading={<TokenAvatar identity={requestAssetKey(chosenAsset())} size={34}/>}
              navigation onPress={()=>assetPicker.set(true)} last/>
          </GroupedCard>
          <If when={choices().warning}><Text style={{color:appTheme().colors.textSecondary,fontSize:12}}>{t("request.asset.warning")}</Text></If>
          <SegmentedControl selected={amountMode()} options={[{id:"open",label:t("request.amount.open")},{id:"fixed",label:t("request.amount.fixed")}]}
            onSelect={mode=>{amountMode.set(mode);if(mode==="open")amount.set("");closeFiat();}}/>
          <If when={amountMode()==="fixed"}>
            <AmountHeroBox label={t("request.amount")} accessibilityLabel={editingFiat()?t("request.fiat.input",{currency:fiatCurrency()}):t("request.amount.input")}
              value={editingFiat()?.text??amount()} placeholder="0"
              onChange={value=>{const draft=editingFiat();if(draft)fiatDraft.set({...draft,text:value});else amount.set(value);clearFeedback();}}
              trailing={<Text style={{color:appTheme().colors.textSecondary,fontWeight:"700"}}>{editingFiat()?.currency??assetLabel(chosenAsset())}</Text>}/>
            <If when={editingFiat()} else={<If when={fiatAvailable()}>
              <FresnicaButton label={t("request.fiat.open",{currency:fiatCurrency()})} disabled={!freshXlmQuote()} variant="secondary"
                onPress={()=>{const quote=freshXlmQuote();if(quote&&fiatAvailable())fiatDraft.set({scope:fiatScope(),currency:fiatCurrency(),text:"",quote});clearFeedback();}}/>
              <If when={!freshXlmQuote()}><Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("request.fiat.unavailable")}</Text></If>
            </If>}>
              {draft=><View style={{gap:8}}>
                <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{draft().quote?t("request.fiat.rate",{rate:draft().quote!.rate,currency:draft().currency}):t("request.fiat.expired")}</Text>
                <If when={previewXlm()}>{value=><Text>{t("request.fiat.preview",{amount:value()})}</Text>}</If>
                <If when={draft().text&&draft().quote&&!previewXlm()}><Text>{t("request.fiat.invalid")}</Text></If>
                <FresnicaButton label={t("request.fiat.cancel")} variant="secondary" onPress={closeFiat}/>
                <If when={draft().quote} else={<FresnicaButton label={t("request.fiat.newQuote")} disabled={!freshXlmQuote()} onPress={()=>{const q=freshXlmQuote(),d=editingFiat();if(q&&d)fiatDraft.set({...d,quote:q});}}/>}>
                  <FresnicaButton label={t("request.fiat.apply")} disabled={!previewXlm()} onPress={()=>{const value=previewXlm();if(value&&editingFiat()){amount.set(value);closeFiat();}}}/>
                </If>
              </View>}
            </If>
          </If>
          <GroupedCard><ListRow title={t("request.memo")} value={t(`request.memo.type.${memoType()}`)} navigation onPress={()=>memoPicker.set(true)} last/></GroupedCard>
          <If when={memoType()!=="none"}><FieldInput label={t(`request.memo.input.${memoType()}`)} placeholder={t(`request.memo.placeholder.${memoType()}`)}
            value={memo()} onChange={value=>{memo.set(value);clearFeedback();}}/></If>
          <FieldInput label={t("request.message.input")} placeholder={t("request.message.placeholder")} value={message()}
            onChange={value=>{message.set(value);clearFeedback();}}/>
          <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{t("request.message.hint")}</Text>
          <If when={projection().error}>{err=><Text style={{fontSize:13,color:appTheme().colors.negative}}>{err()}</Text>}</If>
        </View>
      </Scroll>
      <StickyBottomBar>
        <FresnicaButton label={t("receive.createRequestLink")} disabled={!projection().uri||busy()} onPress={()=>{
          const uri=projection().uri;if(uri&&active()){feedback.set(null);outputError.set(null);preview.set({scope:ledgerReadScopeKey(),uri});}
        }}/>
      </StickyBottomBar>
      <BottomSheet open={assetPicker()} title={t("request.asset")} onClose={()=>assetPicker.set(false)}>
        <GroupedCard><Each of={choices().assets} key={requestAssetKey}>{asset=><ListRow
          leading={<TokenAvatar identity={requestAssetKey(asset())} size={34}/>} title={assetLabel(asset())}
          subtitle={asset().kind==="credit"?shortAddress((asset() as {issuer:string}).issuer):t("assets.picker.native")}
          selected={requestAssetKey(chosenAsset())===requestAssetKey(asset())}
          accessibilityLabel={asset().kind==="credit"?t("request.assetChoiceIssued",{code:assetLabel(asset()),issuer:(asset() as {issuer:string}).issuer}):t("request.assetChoice",{asset:"XLM"})}
          onPress={()=>{const choice=choices().assets.find(a=>requestAssetKey(a)===requestAssetKey(asset()));if(choice){chosenAsset.set(choice);closeFiat();}assetPicker.set(false);}}
        />}</Each></GroupedCard>
      </BottomSheet>
      <BottomSheet open={memoPicker()} title={t("request.memo")} onClose={()=>memoPicker.set(false)}>
        <GroupedCard><Each of={MEMOS} key={key=>key}>{kind=><ListRow title={t(`request.memo.type.${kind()}`)}
          selected={memoType()===kind()} onPress={()=>{if(memoType()!==kind()){memoType.set(kind());memo.set("");clearFeedback();}memoPicker.set(false);}}/>
        }</Each></GroupedCard>
      </BottomSheet>
      <BottomSheet open={visiblePreview()!==null} title={t("request.uri")} onClose={()=>preview.set(null)}>
        <If when={qrResult().uri} else={<Text>{qrResult().tooLong?t("request.qr.tooLong"):t("request.error.invalid")}</Text>}>
          {uri=><View style={{alignItems:"center",padding:14,borderRadius:16,backgroundColor:"#FFFFFF"}}><Image src={uri()} style={{width:210,height:210}}/></View>}
        </If>
        <If when={visiblePreview()}>{p=><Text style={{color:appTheme().colors.textSecondary,fontSize:12}}>{p().uri}</Text>}</If>
        <If when={outputError()}>{err=><Text style={{color:appTheme().colors.negative}}>{err()}</Text>}</If>
        <If when={feedback()}>{ok=><Text>{ok()}</Text>}</If>
        <View style={{flexDirection:"row",gap:10}}>
          <View style={{flex:1}}><FresnicaButton label={t("request.copy")} disabled={!visiblePreview()||busy()} icon="copy" onPress={()=>void runOutput("copy")}/></View>
          <View style={{flex:1}}><FresnicaButton label={t("request.share")} disabled={!visiblePreview()||busy()} icon="share2" variant="secondary" onPress={()=>void runOutput("share")}/></View>
        </View>
      </BottomSheet>
    </View>
  );
}
