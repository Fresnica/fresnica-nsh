import { expect,open,test } from "nsh/test";
import type {App} from "nsh/test";
const read=(app:App,label:string)=>Number(app.texts().find(x=>x.startsWith(label+" "))?.slice(label.length+1));
const has=(app:App,line:string)=>expect(app.texts()).toContain(line);
async function started(app:App){
  await app.press("Start ledger");
  await app.clock!.fastForward(1000);
  expect(read(app,"Reads")).toBeGreaterThan(0);
  has(app,"Mode live");
}
test("wallet reads: account effect + forced post-submit bypass, latest same-scope response wins",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:2600,width:390});
  await started(app);
  const streamCount=read(app,"Streams");
  await app.press("Switch A");await app.clock!.fastForward(1000);
  expect(read(app,"Streams")).toBeGreaterThan(streamCount);has(app,"Mode live");
  const before=read(app,"Reads"), observed=read(app,"Balance");
  await app.press("Hydrate old cache");has(app,`Balance ${observed}`);has(app,"Cache false");
  await app.press("Normal read");
  expect(read(app,"Reads")).toBe(before);
  await app.press("Post-submit invalidation");
  expect(read(app,"Reads")).toBeGreaterThan(before);
  const after=read(app,"Reads");
  await app.press("Emit effect");await app.clock!.fastForward(150);await app.clock!.fastForward(350);
  expect(read(app,"Reads")).toBeGreaterThan(after);
  await app.press("Toggle hold");
  await app.press("Force read");const older=read(app,"Reads");
  await app.press("Force read");const newer=read(app,"Reads");
  expect(newer).toBeGreaterThan(older);
  await app.press("Resolve newest");has(app,`Balance ${newer}`);
  await app.press("Resolve oldest");has(app,`Balance ${newer}`);
});
test("wallet reads: old account response and derived HD child cannot inherit stale state",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:2600,width:390});
  await started(app);
  await app.press("Toggle hold");await app.press("Force read");
  await app.press("Switch B");has(app,"Account Ledger B");has(app,"Balance none");has(app,"Offers ");
  await app.clock!.fastForward(500);
  const newest=read(app,"Reads");
  await app.press("Resolve newest");has(app,`Balance ${newest}`);
  await app.press("Resolve oldest");has(app,`Balance ${newest}`);
  await app.press("Toggle hold");await app.press("Protected parent");await app.clock!.fastForward(500);
  has(app,"Account Ledger Parent");expect(read(app,"Balance")).toBeGreaterThan(0);
  await app.press("Toggle hold");await app.press("Derive child");
  has(app,"Account Ledger Child");has(app,"Balance none");has(app,"Offers ");
});
test("wallet reads: resume, network recovery, exact node switch and stale catalog",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:2600,width:390});
  await started(app);
  const before=read(app,"Reads");await app.setLifecycle("background");
  await app.clock!.fastForward(50000);expect(read(app,"Reads")).toBe(before);
  await app.setLifecycle("active");await app.clock!.fastForward(1000);
  expect(read(app,"Reads")).toBeGreaterThan(before);
  const again=read(app,"Reads");await app.setNetworkState({kind:"none"});await app.clock!.fastForward(35000);
  expect(read(app,"Reads")).toBe(again);
  await app.setNetworkState({kind:"wifi"});await app.clock!.fastForward(1000);expect(read(app,"Reads")).toBeGreaterThan(again);
  const oldNode=read(app,"Reads");await app.press("Switch node");await app.clock!.fastForward(1000);
  expect(read(app,"Reads")).toBeGreaterThan(oldNode);
  await app.press("Hold catalog");await app.press("Switch network");await app.clock!.fastForward(1000);
  await app.press("Fresh catalog");has(app,"Catalog CAT-testnet");
  await app.press("Resolve catalog");has(app,"Catalog CAT-testnet");
});
test("wallet reads: missing account uses 60-second polling and node Retry-After survives manual retry",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:2600,width:390});
  await app.press("Toggle offline account");await app.press("Start ledger");await app.clock!.fastForward(1000);
  has(app,"Mode inactive");
  const old=read(app,"Latest");await app.clock!.fastForward(15000);expect(read(app,"Latest")).toBe(old);
  await app.clock!.fastForward(45000);expect(read(app,"Latest")).toBeGreaterThan(old);
  await app.press("Toggle offline account");await app.press("Toggle rate limit");await app.press("Switch node");await app.clock!.fastForward(1000);
  const p=read(app,"Probes");await app.press("Force read");await app.clock!.fastForward(58000);expect(read(app,"Probes")).toBe(p);
  await app.press("Toggle rate limit");await app.clock!.fastForward(3000);expect(read(app,"Probes")).toBeGreaterThan(p);
});

test("wallet reads: live health probe every 30s, deduplicated 250ms effects and 15s polling fallback",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:2600,width:390});
  await started(app);
  const healthy=read(app,"Latest");
  await app.clock!.fastForward(14000);expect(read(app,"Latest")).toBe(healthy);
  await app.clock!.fastForward(15000);expect(read(app,"Latest")).toBeGreaterThan(healthy);
  await app.clock!.fastForward(500);
  const before=read(app,"Reads");
  await app.press("Emit effect");await app.press("Emit duplicate");
  await app.clock!.fastForward(150);await app.clock!.fastForward(300);
  expect(read(app,"Reads")).toBe(before+1);
  const after=read(app,"Reads");await app.press("Emit duplicate");
  await app.clock!.fastForward(150);await app.clock!.fastForward(300);
  expect(read(app,"Reads")).toBe(after);
  await app.press("Fail stream");await app.clock!.fastForward(150);
  has(app,"Mode polling");const polling=read(app,"Latest");
  await app.clock!.fastForward(15000);expect(read(app,"Latest")).toBeGreaterThan(polling);
});
test("wallet reads: lock retires a held native result and unlock refreshes the exact account",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:2600,width:390});
  await started(app);
  const old=read(app,"Balance");
  await app.press("Toggle hold");await app.press("Force read");
  await app.press("Toggle lock");await app.press("Resolve oldest");
  has(app,`Balance ${old}`);has(app,"Cache true");has(app,"Loading false");
  await app.press("Toggle hold");await app.press("Toggle lock");
  await app.clock!.fastForward(1000);expect(read(app,"Balance")).toBeGreaterThan(old);has(app,"Cache false");
});

test("wallet recovery reads journal on cold start/restart and isolates old account/network receipts",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:3400,width:390});
  await app.press("Seed pending");
  await started(app);
  expect(read(app,"Checks")).toBeGreaterThan(0);has(app,"Pending 1");
  await app.press("Confirm next lookup");await app.press("Restart owner");await app.clock!.fastForward(1000);
  has(app,"Pending 0");has(app,"Terminal 0");has(app,"History 1");
  // The durable terminal belongs to the original signer, not the new selected account.
  await app.press("Switch B");await app.clock!.fastForward(1000);
  has(app,"Pending 0");has(app,"Terminal 0");
  await app.press("Switch A");await app.clock!.fastForward(1000);has(app,"Terminal 0");has(app,"History 1");
  await app.press("Switch network");await app.clock!.fastForward(1000);
  has(app,"Terminal 0");has(app,"Pending 0");
});

test("wallet transaction invalidation checks exact hash; a held old-network response cannot paint new Activity",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:3400,width:390});
  await started(app);await app.press("Seed pending");await app.press("Hold journal");await app.press("Announce hash");
  await app.clock!.fastForward(1000);has(app,"Pending 1");
  expect(read(app,"Checks")).toBeGreaterThan(0);
  await app.press("Switch network");await app.clock!.fastForward(1000);has(app,"Pending 0");
  await app.press("Release journal");await app.clock!.fastForward(1000);
  has(app,"Pending 0");has(app,"Terminal 0");
  await app.press("Switch network");await app.clock!.fastForward(1000);has(app,"Pending 1");
});

test("wallet lost submission receipt preserves original hash over restart and 60s unknown; no replacement POST",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:4200,width:390});
  await started(app);await app.press("Submit lost response");
  has(app,"POSTs 1");has(app,"Pending 1");has(app,"Result uncertain");
  has(app,"b".repeat(64));has(app,"Do not send the payment again until its status is resolved.");
  await app.press("Restart owner");await app.clock!.fastForward(61000);
  has(app,"Pending 1");has(app,"Terminal 0");has(app,"POSTs 1");
  await app.press("Submit lost response");has(app,"POSTs 1");
  await app.press("Confirm next lookup");await app.press("Force read");await app.clock!.fastForward(1000);
  has(app,"Pending 0");has(app,"History 1");has(app,"Ledger 50");has(app,"POSTs 1");
});

test("wallet preparation owner refuses old account or old node ID before native submission",async()=>{
  const app=await open("./__fixtures__/LedgerWalletFixture.tsx",{clock:{},height:4200,width:390});
  await started(app);await app.press("Prepare fixture");await app.press("Switch B");
  await app.press("Submit prepared fixture");has(app,"POSTs 0");
  await app.press("Switch A");await app.press("Prepare fixture");await app.press("Switch node");
  await app.press("Submit prepared fixture");has(app,"POSTs 0");
  await app.press("Prepare fixture");await app.press("Submit prepared fixture");
  has(app,"POSTs 1");has(app,"Result uncertain");
});
