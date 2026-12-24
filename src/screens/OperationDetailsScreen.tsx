// Full-page OperationDetailsScreen aligned 1:1 with ref-mobile/src/features/activity/OperationDetailsScreen.tsx
import { Clipboard, Scroll, Text, View, computed, effect, cleanup, lifecycle, signal, type JSX } from "nsh";
import { t } from "../i18n";
import { activeTab, activityStack, openDappInBrowser, selectedOperation } from "../state/navigation";
import {selectionScope} from "../core/history/operationSelection";
import type {HistoryDetailResult} from "../core/history/historyWindow";
import {toHistoryEntry} from "../core/historyDisplayVisibility";
import {activityEntryPresentation} from "../core/ref/activityList";
import {historyDetailRows,historyDetailWarnings} from "../core/history/detailRows";
import { transactionExplorerUrl } from "../core/ref/transactionExplorer";
import {
  appTheme,
  ledgerReadScopeKey,ledgerReadRevision,loadHistoryOperationDetails,selectedWallet,
  contacts,
  formatDisplayAmount,
  network,
  shortAddress,
  statusBanner,
  wallets,
} from "../state/wallet";
import {
  AppIcon,
  CopyAddressButton,
  FresnicaButton,
  GroupedCard,
  IconButton,
  StatusPill,
  StickyBottomBar,
  SubpageHeader,
  StateView,
} from "../ui/components";

function resolveParticipant(addr?: string | null): string {
  if (!addr) return "—";
  const w = wallets().find((x) => x.address === addr);
  if (w) return `${w.name} (${shortAddress(addr)})`;
  const c = contacts().find((x) => x.address === addr);
  if (c) return `${c.name} (${shortAddress(addr)})`;
  return shortAddress(addr);
}

function OpRow(props: { label: string; value: string; mono?: boolean; trailing?: JSX.Element; last?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 48,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
      }}
    >
      <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textSecondary }}>
        {props.label}
      </Text>
      <Text
        style={{
          flex: 1,
          textAlign: "right",
          fontSize: props.mono ? 11 : 13,
          lineHeight: props.mono ? 15 : 18,
          fontWeight: "600",
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.value}
      </Text>
      <If when={props.trailing}>{(el) => el()}</If>
    </View>
  );
}

export function OperationDetailsScreen() {
  const detail=signal<HistoryDetailResult|null>(null);
  const loading=signal(false),failed=signal(false);
  let generation=0;
  const scoped=()=>selectionScope()===ledgerReadScopeKey()&&Boolean(selectedWallet());
  const current=()=>scoped()&&activeTab()==="activity"&&lifecycle()==="active"&&activityStack.routes().at(-1)==="operation-details";
  const refresh=async()=>{
    const op=selectedOperation(),scope=selectionScope();
    if(!op||!current())return;
    const version=++generation;
    loading.set(true);failed.set(false);
    const valid=()=>generation===version&&current()&&selectedOperation()?.operationId===op.operationId&&selectionScope()===scope;
    try{const result=await loadHistoryOperationDetails(op.operationId);if(valid())detail.set(result);}
    catch{if(valid())failed.set(true);}
    finally{if(valid())loading.set(false);}
  };
  let key="";
  effect(()=>{
    const scope=ledgerReadScopeKey(),op=selectedOperation();ledgerReadRevision();lifecycle();activeTab();activityStack.routes();
    const next=scope+":"+op?.operationId;
    if(next!==key){generation++;key=next;detail.set(op&&scoped()?{status:"ready",operation:op,fromCache:true}:null);failed.set(false);loading.set(false);}
    if(current())queueMicrotask(()=>void refresh());
    else {generation++;loading.set(false);}
  });
  cleanup(()=>{generation++;});
  const visible=computed(()=>scoped()?detail():null);
  const op=computed(()=>{const d=visible();return d?.status==="ready"?d.operation:null;});
  const entry=computed(()=>op()?toHistoryEntry(op()!,selectedWallet()?.address??""):null);
  const rows=computed(()=>entry()?historyDetailRows(entry()!,t,formatDisplayAmount).map((r,i)=>({...r,id:String(i)})):[]);
  const warnings=computed(()=>entry()?historyDetailWarnings(entry()!,t):[]);
  const status=()=>op()?.entry?.successful===true?"successful":op()?.entry?.successful===false?"failed":"unknown";
  const explorer=()=>op()?transactionExplorerUrl(network()==="mainnet"?"stellar-mainnet":"stellar-testnet",op()!.txHash):null;
  return <View style={{flex:1,backgroundColor:appTheme().colors.background}}>
    <SubpageHeader title={t("activity.details")} onBack={()=>{generation++;selectionScope.set(null);selectedOperation.set(null);activityStack.pop();}}
      trailing={<IconButton icon="refreshCw" size={18} color={loading()?appTheme().colors.actionPrimary:appTheme().colors.textSecondary}
        accessibilityLabel={t("activity.detail.refresh")} onPress={()=>void refresh()}/>}/>
    <If when={entry()} else={<View style={{padding:16,gap:12}}>
      <StateView title={t(!scoped()||visible()?.status==="not-associated"?"activity.detail.notAssociatedTitle":visible()?.status==="not-found"?"activity.detail.notFoundTitle":visible()?.status==="unsupported-account"?"activity.detail.unsupportedAccountTitle":failed()?"activity.detail.errorTitle":"activity.state.loadingTitle")} message={t(!scoped()||visible()?.status==="not-associated"?"activity.detail.notAssociatedMessage":visible()?.status==="not-found"?"activity.detail.notFoundMessage":visible()?.status==="unsupported-account"?"activity.detail.unsupportedAccountMessage":failed()?"activity.detail.errorMessage":"activity.detail.loadingMessage")}/>
      <If when={failed()&&scoped()}><FresnicaButton label={t("common.refresh")} onPress={()=>void refresh()}/></If>
    </View>}>
      {e=><View style={{flex:1}}>
        <Scroll style={{flex:1}} refreshing={loading()} onRefresh={()=>void refresh()}>
          <View style={{padding:16,paddingBottom:24,gap:14}}>
            <View style={{alignItems:"center",gap:8,paddingVertical:14}}>
              <AppIcon name={status()==="failed"?"circleAlert":"arrowLeftRight"} size={34} color={appTheme().colors.actionPrimary}/>
              <Text style={{fontSize:20,fontWeight:"700",textAlign:"center",color:appTheme().colors.textPrimary}}>{activityEntryPresentation(e(),t,formatDisplayAmount).title}</Text>
              <If when={e().kind!=="failed"&&activityEntryPresentation(e(),t,formatDisplayAmount).primary}><Text style={{fontSize:16,textAlign:"center",fontWeight:"600",color:appTheme().colors.textPrimary}}>{activityEntryPresentation(e(),t,formatDisplayAmount).primary}</Text></If>
              <StatusPill label={t(`activity.detail.status.${status()}`)} tone="primary"/>
              <Text style={{fontSize:12,color:appTheme().colors.textSecondary}}>{new Date(e().occurredAt).toLocaleString()}</Text>
            </View>
            <If when={failed()||loading()||visible()?.status==="ready"&&(visible() as {fromCache?:boolean}).fromCache}>
              <Text style={{fontSize:13,color:appTheme().colors.textSecondary}}>{t(failed()?"activity.detail.cache.degraded":loading()?"activity.detail.cache.revalidating":"activity.detail.cache.cachedTitle")}</Text>
            </If>
            <GroupedCard>
              <Each of={rows()} key={row=>row.id}>
                {row=><OpRow label={row().label} value={row().identifier?shortAddress(row().value):row().value} mono={row().identifier} trailing={row().identifier?<CopyAddressButton address={row().value} label={t("common.copy")}/>:undefined}/>}
              </Each>
              <OpRow label={t("activity.txHash")} value={shortAddress(e().transactionHash)} mono={true} trailing={<CopyAddressButton address={e().transactionHash} label={t("activity.copyTxHash")}/>} last={true}/>
            </GroupedCard>
            <Each of={warnings()} key={w=>w}>{warning=><Text style={{fontSize:13,color:appTheme().colors.textSecondary}}>{warning()}</Text>}</Each>
          </View>
        </Scroll>
        <StickyBottomBar>
          <If when={Boolean(explorer())}><FresnicaButton label={t("activity.viewExplorer")} icon="globe" onPress={()=>{const url=explorer();if(url)openDappInBrowser(url);}}/></If>
          <FresnicaButton label={t("activity.copyTxHash")} variant="secondary" icon="copy" onPress={()=>{const h=op()?.txHash;if(h){void Clipboard.writeText(h);statusBanner.set(t("activity.copiedTxHash"));}}}/>
        </StickyBottomBar>
      </View>}
    </If>
  </View>;
}
