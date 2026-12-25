import { expect,open,test } from "nsh/test";
import type { App } from "nsh/test";
const has=(app:App,line:string)=>expect(app.texts()).toContain(line);
async function fixture(){
  const app=await open("./__fixtures__/SubmissionConvergenceFixture.tsx",{clock:{},width:390,height:2000});
  await app.clock!.fastForward(100);has(app,"Phase healthy");return app;
}
test("post-submit exact reference delay budget and duplicate/network isolation",async()=>{
  const app=await fixture();
  await app.press("Other network");
  await app.clock!.fastForward(1000);has(app,"Reads 0");
  await app.press("Announce");await app.press("Duplicate");
  await app.clock!.fastForward(900);has(app,"Reads 0");
  await app.clock!.fastForward(100);has(app,"Reads 1");
  await app.clock!.fastForward(2000);has(app,"Reads 2");
  await app.clock!.fastForward(4000);has(app,"Reads 3");
  await app.clock!.fastForward(8000);has(app,"Reads 4");
  await app.clock!.fastForward(16000);has(app,"Reads 5");has(app,"Checks 5");has(app,"Complete exhausted");
  await app.clock!.fastForward(60000);has(app,"Reads 5");
});
test("post-submit confirmation waits for BOTH exact history hash and ledger height",async()=>{
  const app=await fixture();
  await app.press("Announce");await app.clock!.fastForward(1000);
  has(app,"Reads 1");has(app,"Checks 1");has(app,"Complete none");
  await app.press("Confirm");await app.press("History observed");await app.clock!.fastForward(2000);
  has(app,"Reads 2");has(app,"Checks 1");has(app,"Complete none");
  await app.press("Balance observed");await app.clock!.fastForward(4000);
  has(app,"Reads 3");has(app,"Complete converged");
  await app.clock!.fastForward(60000);has(app,"Reads 3");
});
test("post-submit rejection retires before data reads; offline budget cannot wake stale job",async()=>{
  const app=await fixture();await app.press("Announce");await app.press("Reject");
  await app.clock!.fastForward(1000);has(app,"Reads 0");has(app,"Complete rejected");
  const paused=await fixture();await paused.press("Announce");await paused.press("Pause");
  await paused.clock!.fastForward(61000);has(paused,"Reads 0");
  await paused.press("Resume");await paused.clock!.fastForward(1000);
  has(paused,"Reads 0");has(paused,"Complete exhausted");
});
test("post-submit held stale read cannot converge across node/account change",async()=>{
  const app=await fixture();await app.press("Confirm");await app.press("History observed");await app.press("Balance observed");
  await app.press("Hold");await app.press("Announce");await app.clock!.fastForward(1000);has(app,"Reads 1");
  await app.press("Switch node");await app.clock!.fastForward(100);await app.press("Replace address");await app.press("Release");
  await app.clock!.fastForward(3000);has(app,"Complete none");has(app,"Revision 1");
});
