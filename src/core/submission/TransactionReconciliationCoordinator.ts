// Original ref dd4227b7 TransactionReconciliationCoordinator.ts single-flight
// + trailing-reason algorithm. Rust owns list/CAS, so the reconciler is a thin
// asynchronous batch port rather than the original synchronous Realm port.
import type { TransactionReconciliationReason } from "../ledgerRead/platformTypes";
export function createTransactionReconciliationCoordinator<T>(
  dependencies: Readonly<{
    run: (reason:TransactionReconciliationReason)=>Promise<readonly T[]>;
    onRunStart?: (reason:TransactionReconciliationReason)=>void;
    onRunFailure?: (reason:TransactionReconciliationReason,error:unknown)=>void;
  }>,
) {
  let inFlight: Promise<readonly T[]> | undefined;
  let trailingReason: TransactionReconciliationReason | undefined;
  let stopped=false;
  async function runUntilIdle(initialReason: TransactionReconciliationReason):Promise<readonly T[]> {
    let reason:TransactionReconciliationReason|undefined=initialReason;
    let lastResult:readonly T[]=[];
    let firstFailure:Readonly<{error:unknown}>|undefined;
    while(reason && !stopped) {
      const runReason=reason;
      reason=undefined;
      dependencies.onRunStart?.(runReason);
      try { lastResult=await dependencies.run(runReason); }
      catch(error) {dependencies.onRunFailure?.(runReason,error);firstFailure??={error};}
      if(trailingReason){reason=trailingReason;trailingReason=undefined;}
    }
    if(firstFailure) throw firstFailure.error;
    return lastResult;
  }
  return {
    reconcile(reason:TransactionReconciliationReason) {
      if(stopped)return Promise.resolve([] as readonly T[]);
      if(inFlight){trailingReason=reason;return inFlight;}
      const run=runUntilIdle(reason);
      const tracked=run.finally(()=>{if(inFlight===tracked)inFlight=undefined;});
      inFlight=tracked;
      return tracked;
    },
    stop(){stopped=true;trailingReason=undefined;},
  };
}
