import type { AccountRecord, TransactionReconciliationReason } from "../ledgerRead/platformTypes";
import type { LedgerReadRuntime } from "../ledgerRead/LedgerReadRuntime";
import type { LedgerReadInvalidationStore } from "../ledgerRead/LedgerReadInvalidationStore";
import type { NodeReadSession } from "../ledgerRead/createNodeReadSession";
import { nodeReadError } from "../ledgerRead/nativeAccountEffects";
import { NodeReadError } from "../ledgerRead/NodeReadError";
import { createTransactionReconciliationCoordinator } from "./TransactionReconciliationCoordinator";
import { startPostSubmitReadConvergence, type LedgerObservation } from "./startPostSubmitReadConvergence";
import { blockingSubmission, decodeJournal, journalRow, validSubmission, type SubmissionJournalRow } from "./journal";

export interface SubmissionJournalTransport {
  listSubmissionJournal(network:string):string;
  reconcilePendingTransaction(network:string,walletName:string,hash:string):Promise<string>;
}
export interface SubmissionAccount extends AccountRecord { walletName:string }
export interface SubmissionRecovery {
  reconcile(reason:TransactionReconciliationReason):Promise<void>;
  announce(account:string,hash?:string):boolean;
  close():void;
}

// Thin Rust journal adapter to original reconcilePendingSubmissions:
// synchronous durable listing + one hash-bound GET/CAS per row. Reconciliation
// is never a signer or submitter. The native CAS owns the latest state.
export function bindSubmissionRecovery(deps:{
  networkId:string;
  runtime:LedgerReadRuntime;
  node:NodeReadSession;
  invalidation:LedgerReadInvalidationStore;
  transport:()=>SubmissionJournalTransport;
  accounts:()=>readonly SubmissionAccount[];
  read:(account:SubmissionAccount,current:()=>boolean)=>Promise<LedgerObservation|undefined>;
  onJournalUpdate:(network:string,rows:readonly SubmissionJournalRow[])=>void;
  onFailure:(error:unknown)=>void;
  onComplete?:(result:"converged"|"exhausted"|"rejected")=>void;
}):SubmissionRecovery {
  let stopped=false;
  const eligible=()=>!stopped && deps.runtime.getSnapshot().foreground &&
    deps.runtime.getSnapshot().connectivity!=="offline" && deps.node.getSnapshot().phase==="healthy";
  const list=()=>decodeJournal(deps.transport().listSubmissionJournal(deps.networkId),deps.networkId);
  const accountFor=(address:string)=>deps.accounts().find(a=>a.networkId===deps.networkId&&a.address===address&&!a.hidden)
    ?? deps.accounts().find(a=>a.networkId===deps.networkId&&a.address===address);
  function invalidate(row:SubmissionJournalRow) {
    const account=accountFor(row.account);
    if(account)deps.invalidation.invalidate({networkId:deps.networkId,accountId:account.id,transactionHash:row.tx_hash});
  }
  const controller=createTransactionReconciliationCoordinator<SubmissionJournalRow>({
    async run() {
      if(!eligible())return [];
      const records=list();
      const runtime=deps.runtime.getSnapshot(),generation=deps.node.getSnapshot().generation;
      const current=()=>eligible()&&runtime===deps.runtime.getSnapshot()&&generation===deps.node.getSnapshot().generation;
      const result:SubmissionJournalRow[]=[];
      for(const record of records.filter(blockingSubmission)) {
        if(!current())break;
        const account=accountFor(record.account);
        if(!account)continue; // native retains unresolved orphan for deletion protection
        invalidate(record);
        try {
          const updated=await deps.node.run(async(signal)=>{
            try{
              const raw=await deps.transport().reconcilePendingTransaction(deps.networkId,account.walletName,record.tx_hash);
              if(signal.aborted)throw new NodeReadError("superseded");
              const row:unknown=JSON.parse(raw);
              if(!validSubmission(row,deps.networkId)||row.account!==record.account||row.tx_hash!==record.tx_hash)
                throw new NodeReadError("protocol");
              return row;
            }catch(error){throw nodeReadError(error);}
          });
          if(current()){
            result.push(updated);
            // A late terminal result after the bounded window still invalidates
            // all account read models. It must not restart POST or reset the
            // 60s job. This is also safe when no visible account is selected.
            if(!blockingSubmission(updated))deps.invalidation.refresh({
              networkId:deps.networkId,accountId:account.id,reason:"post-submit",
            });
          }
        }catch(error){
          // Transport uncertainty never converts a row to failed. A later
          // authoritative lookup can still resolve it; failed CAS is not retried by POST.
          if(current())deps.onFailure(error);
        }
      }
      if(current())deps.onJournalUpdate(deps.networkId,list());
      return result;
    },
  });
  const stopConvergence=startPostSubmitReadConvergence({
    networkId:deps.networkId,runtime:deps.runtime,node:deps.node,invalidation:deps.invalidation,
    pending:{get:(network,address,hash)=>journalRow(list(),network,address,hash)},
    coordinator:controller,
    getAccount:id=>deps.accounts().find(a=>a.id===id),
    read:async(account,current)=>{
      const exact=deps.accounts().find(a=>a.id===account.id && a.address===account.address && a.networkId===deps.networkId);
      return exact&&current()?deps.read(exact,current):undefined;
    },
    onComplete:result=>deps.onComplete?.(result),
  });
  const announce=(address:string,hash?:string)=>{
    if(stopped)return false;
    let matched=false;
    try {
      const rows=list();
      deps.onJournalUpdate(deps.networkId,rows);
      for(const row of rows) {
        if(row.account!==address || (hash!==undefined&&row.tx_hash!==hash))continue;
        const recent=Date.now()-Date.parse(row.updated_at??row.submitted_at)<60000;
        if(hash!==undefined||blockingSubmission(row)||recent){invalidate(row);matched=true;}
      }
    }catch(error){deps.onFailure(error);}
    return matched;
  };
  // Cold start and network re-entry: journal survives process death. Resume
  // unresolved hashes and recent terminal observations that may not yet be in
  // history. Nothing signs or sends the persisted signed XDR again.
  try{
    const rows=list();
    deps.onJournalUpdate(deps.networkId,rows);
    for(const row of rows) {
      if(blockingSubmission(row) || Date.now()-Date.parse(row.updated_at??row.submitted_at)<60000)invalidate(row);
    }
  }catch(error){deps.onFailure(error);}
  return {
    async reconcile(reason) { if(eligible())await controller.reconcile(reason); },
    announce,
    close(){stopped=true;controller.stop();stopConvergence();},
  };
}
