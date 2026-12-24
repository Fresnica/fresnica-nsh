import { expect,test } from "nsh/test";
import { createTransactionReconciliationCoordinator } from "./TransactionReconciliationCoordinator";
import type { TransactionReconciliationReason } from "../ledgerRead/platformTypes";
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>resolve=done);return {resolve,promise};}
test("transaction reconciliation serializes runs and retains one trailing lifecycle reason",async()=>{
  const gate=deferred(),reasons:TransactionReconciliationReason[]=[];
  let active=0,peak=0;
  const owner=createTransactionReconciliationCoordinator<string>({async run(reason){
    active++;peak=Math.max(active,peak);reasons.push(reason);
    if(reason==="cold-start")await gate.promise;
    active--;return [reason];
  }});
  const first=owner.reconcile("cold-start");
  const second=owner.reconcile("manual-refresh");
  const third=owner.reconcile("network-recovery");
  expect(first===second&&second===third).toBe(true);
  gate.resolve();
  expect(await first).toEqual(["network-recovery"]);
  expect(reasons).toEqual(["cold-start","network-recovery"]);
  expect(peak).toBe(1);
});
test("transaction reconciliation stop retires queued recovery, never starts old-network trailing work",async()=>{
  const gate=deferred(),reasons:TransactionReconciliationReason[]=[];
  const owner=createTransactionReconciliationCoordinator<string>({async run(reason){
    reasons.push(reason);await gate.promise;return [reason];
  }});
  const first=owner.reconcile("cold-start");owner.reconcile("foreground");owner.stop();
  gate.resolve();await first;
  expect(reasons).toEqual(["cold-start"]);expect(await owner.reconcile("manual-refresh")).toEqual([]);
});
