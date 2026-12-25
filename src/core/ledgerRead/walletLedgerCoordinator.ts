import { bindNodeAccountEffects } from "./bindNodeAccountEffects";
import { createForegroundAccountSync, type ForegroundAccountSync } from "./createForegroundAccountSync";
import { createNodeReadSession, type NodeReadSession, type NodeReadSnapshot } from "./createNodeReadSession";
import { createLedgerReadRuntime } from "./LedgerReadRuntime";
import { createLedgerReadInvalidationStore, type LedgerReadRefresh } from "./LedgerReadInvalidationStore";
import { startLedgerReadLifecycle } from "./startLedgerReadLifecycle";
import { decodeNodeResult, nativeAccountEffects, nodeReadError, type NativeLedgerTransport } from "./nativeAccountEffects";
import { createReadOwnership, ledgerAccountId, ledgerScopeKey, type LedgerScope, type ReadTicket } from "./readOwnership";
import { NodeReadError } from "./NodeReadError";
import type { InternetConnectivity, AccountRecord } from "./platformTypes";
import type { AccountSyncMode } from "./AccountEffects";
import { bindSubmissionRecovery, type SubmissionRecovery, type SubmissionJournalTransport, type SubmissionAccount } from "../submission/bindSubmissionRecovery";
import type { SubmissionJournalRow } from "../submission/journal";
import type { LedgerObservation } from "../submission/startPostSubmitReadConvergence";

export function createWalletLedgerCoordinator(deps:{
  native:()=>NativeLedgerTransport;
  onScopeChanged:()=>void;
  onRetired:()=>void;
  onInvalidate:()=>void;
  onNodeState:(status:NodeReadSnapshot)=>void;
  onSyncMode:(mode:AccountSyncMode)=>void;
  onFailure:(error:unknown)=>void;
  journal:()=>SubmissionJournalTransport;
  accounts:()=>readonly SubmissionAccount[];
  onJournalUpdate:(network:string,rows:readonly SubmissionJournalRow[])=>void;
  readSubmissionObservation:(account:SubmissionAccount,node:NodeReadSession,current:()=>boolean)=>Promise<LedgerObservation|undefined>;
}) {
  const runtime=createLedgerReadRuntime();
  runtime.update({foreground:false,connectivity:"unknown"});
  const invalidation=createLedgerReadInvalidationStore();
  const ownership=createReadOwnership();
  let node:NodeReadSession|undefined, sync:ForegroundAccountSync|undefined, recovery:SubmissionRecovery|undefined;
  let stopLifecycle:()=>void=()=>{}, stopSyncMode:()=>void=()=>{};
  let enabled=false, appState="background", connectivity:InternetConnectivity="unknown";
  let revision=0;
  const appListeners=new Set<(state:string)=>void>();
  const connectivityListeners=new Set<(state:InternetConnectivity)=>void>();
  const subscribe=<T,>(set:Set<(state:T)=>void>, listener:(state:T)=>void) => {
    set.add(listener);return ()=>{set.delete(listener);};
  };
  const passphrase=(network:string)=>network==="mainnet"?
    "Public Global Stellar Network ; September 2015":"Test SDF Network ; September 2015";
  function retire() {
    ownership.retire();
    try { deps.native().retireLedgerReads(); } catch(err) { deps.onFailure(err); }
    deps.onRetired();
  }
  function stop() {
    recovery?.close();recovery=undefined;
    stopSyncMode();sync?.close();sync=undefined;
    stopLifecycle();stopLifecycle=()=>{};
    node?.close();node=undefined;
  }
  function canRead() {
    return !enabled || (runtime.getSnapshot().foreground && runtime.getSnapshot().connectivity!=="offline"
      && node?.getSnapshot().phase==="healthy");
  }
  function refresh(reason:LedgerReadRefresh["reason"]) {
    const scope=ownership.scope();
    if(!scope) return;
    invalidation.refresh({networkId:scope.network,accountId:ledgerAccountId(scope),reason});
  }
  invalidation.subscribe(()=>{
    const scope=ownership.scope();
    if(!scope) return;
    const next=invalidation.getRevision(scope.network,ledgerAccountId(scope));
    if (next===revision) return;
    revision=next;
    if(enabled && canRead()) deps.onInvalidate();
  });
  function target(scope:LedgerScope):AccountRecord {
    return {id:ledgerAccountId(scope),address:scope.address,networkId:scope.network,identityKind:"classic"};
  }
  function configure(next:LedgerScope|null,persistent:boolean) {
    const previous=ownership.scope();
    const changed=ownership.transition(next);
    const modeChanged=enabled!==persistent;
    enabled=persistent;
    if (!changed && !modeChanged) return;
    retire();
    if(changed) deps.onScopeChanged();
    if(!next || !enabled) {stop();return;}
    revision=invalidation.getRevision(next.network,ledgerAccountId(next));
    if(!node || previous?.network!==next.network || modeChanged) {
      stop();
      // Construct on a paused Runtime; original lifecycle then activates it.
      runtime.update({foreground:false,connectivity});
      const net=next.network;
      node=createNodeReadSession({
        endpoint:next.endpoint,networkPassphrase:passphrase(net),runtime,
        probe: async(endpoint, signal)=>{
          if(signal.aborted) throw new NodeReadError("superseded");
          const data=decodeNodeResult<{networkPassphrase:string}>(await deps.native().probeLedgerNode(net,endpoint));
          if(signal.aborted) throw new NodeReadError("superseded");
          return data.networkPassphrase;
        },
        onState(status){
          if(status.phase!=="healthy") retire();
          deps.onNodeState(status);
          if(status.phase==="healthy") queueMicrotask(()=>{
            if (node?.getSnapshot()===status && enabled) refresh("node-recovery");
          });
        },
      });
      const activeNode=node;
      recovery=bindSubmissionRecovery({
        networkId:net,runtime,node:activeNode,invalidation,
        transport:deps.journal,accounts:deps.accounts,
        read:(account,current)=>deps.readSubmissionObservation(account,activeNode,current),
        onJournalUpdate:deps.onJournalUpdate,onFailure:deps.onFailure,
      });
      const activeRecovery=recovery;
      sync=createForegroundAccountSync({
        networkId:net,runtime,node:activeNode,
        invalidation:{...invalidation,refresh(input){
          invalidation.refresh(input);
          if(input.reason==="account-effects")void activeRecovery.reconcile("account-effects").catch(deps.onFailure);
        }},
        effects:bindNodeAccountEffects(activeNode,(endpoint)=>nativeAccountEffects(deps.native(),net,endpoint)),
        confirmMissing:(address)=>activeNode.run(async(signal,endpoint)=>{
          const response=decodeNodeResult<{missing:boolean}>(await deps.native().confirmMissingAccount(net,endpoint,address));
          if(signal.aborted) throw new NodeReadError("superseded");
          return response.missing;
        }),
        onFailure:()=>deps.onFailure(new NodeReadError("unavailable")),
        isReading:()=>ownership.isReading("balance") || ownership.isReading("history"),
      });
      stopSyncMode=sync.subscribe(()=>deps.onSyncMode(sync!.getSnapshot().mode));
      sync.setAccount(target(next));
      stopLifecycle=startLedgerReadLifecycle({
        runtime,node:activeNode,invalidation,networkId:net,
        getAccounts:deps.accounts,currentAppState:appState,
        coordinator:activeRecovery,
        subscribeAppState: listener=>subscribe(appListeners,listener),
        subscribeConnectivity: listener=>{
          const stop=subscribe(connectivityListeners,listener);listener(connectivity);return stop;
        },
        onFailure:deps.onFailure,
      });
    } else {
      if(previous?.endpoint!==next.endpoint) node.replaceEndpoint(next.endpoint);
      sync?.setAccount(target(next));
      refresh("manual-refresh");
    }
  }
  function updateLifecycle(state:string, connection:InternetConnectivity) {
    if(state===appState && connection===connectivity) return;
    // Before runtime callbacks start/retire streams or reads, retire native
    // disk writes and every JS ticket for the former lifecycle.
    retire();
    const oldState=appState, oldConn=connectivity;
    appState=state;connectivity=connection;
    if(oldState!==state) appListeners.forEach(listener=>listener(state));
    if(oldConn!==connection) connectivityListeners.forEach(listener=>listener(connection));
  }
  function begin(resource:string,scope:LedgerScope):ReadTicket {
    if(!canRead()) {node?.retry();throw new NodeReadError("cooldown");}
    return ownership.begin(resource,scope);
  }
  async function load<T>(ticket:ReadTicket, loadValue:()=>Promise<T>):Promise<T> {
    ownership.assertOwned(ticket);
    try {
      const invoke=async()=>{
        try{return await loadValue();}catch(error){throw nodeReadError(error);}
      };
      const result=enabled && node ? await node.run(invoke,ticket.signal) : await invoke();
      ownership.assertOwned(ticket);
      return result;
    } catch(error) {
      ownership.assertOwned(ticket);
      throw error;
    }
  }
  function restartCurrent() {
    const scope=ownership.scope();
    if(!scope || !enabled || !canRead())return;
    // A local mutation can retire the native stream without changing the
    // selected account/node. Rebind explicitly instead of leaving a silent
    // JavaScript handle that still claims to be live.
    retire();
    sync?.setAccount(undefined);
    sync?.setAccount(target(scope));
    refresh("manual-refresh");
  }
  return {configure,updateLifecycle,retire,restartCurrent,canRead,begin,load,finish:ownership.finish,owned:ownership.owned,
    isReading:ownership.isReading,scope:ownership.scope,refresh,
    announceSubmission(network:string,address:string,hash?:string){return ownership.scope()?.network===network ? recovery?.announce(address,hash)??false:false;},
    reconcile(reason:import("./platformTypes").TransactionReconciliationReason){return recovery?.reconcile(reason)??Promise.resolve();},
    retry:()=>node?.retry(), close(){retire();stop();ownership.transition(null);},runtime,invalidation};
}
