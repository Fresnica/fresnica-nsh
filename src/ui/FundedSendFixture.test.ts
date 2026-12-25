import { expect, open, test } from "nsh/test";
const address="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const other="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";

test("Funded Send validates typed memo and clears previous automatic memo across actual picker and manual destination", async()=>{
  const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
  await app.press("Open funded Send");
  await app.clock!.fastForward(1000);
  await app.type("Amount","1");
  await app.press("ID");
  await app.type("Memo (ID)","not-a-number");
  await app.press("Continue");
  expect(app.texts()).toContain("ID memo must contain digits only");
  await app.press("None");
  await app.press("Continue");
  await app.press("Choose recipient");
  expect(app.texts()).toContain("GAXU…RWNY");
  expect(app.texts()).toContain("ID: 42");
  await app.press("My wallets");
  expect(app.texts()).not.toContain("Invoice Contact");
  await app.press("Address book");
  await app.press("Invoice Contact");
  expect(app.value("Destination address")).toBe(address);
  await app.press("Back");
  expect(app.value("Memo (ID)")).toBe("42");
  await app.press("Continue");
  await app.press("Choose recipient");
  await app.press("Plain Contact");
  await app.press("Back");
  expect(app.texts()).not.toContain("Memo (ID)");
  await app.press("Continue");
  await app.press("Choose recipient");
  await app.press("Invoice Contact");
  await app.clear("Destination address");
  await app.type("Destination address",other);
  expect(app.value("Destination address")).toBe(other);
  await app.press("Back");
  expect(app.texts()).not.toContain("Memo (ID)");
  await app.press("Continue");
  const uri=`web+stellar:pay?destination=${address}&amount=12.5&memo=dinner&memo_type=MEMO_TEXT`;
  await app.paste("Destination address",{text:uri});
  expect(app.texts().join("\n")).toContain("This is not a valid supported Stellar payment request");
  expect(app.value("Destination address")).toBe(other+uri);
  await app.clear("Destination address");
  await app.paste("Destination address",{text:uri});
  // Compatible URI prefill is applied rather than turning memo into plain address.
  expect(app.texts().join("\n")).toContain("Continue");
  expect(app.value("Amount")).toBe("12.5");
  expect(app.value("Memo (TEXT)")).toBe("dinner");
});

test("Send Max and Continue wait for exact native availability without overwriting typing",async()=>{
  const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
  await app.press("Open funded Send");await app.clock!.fastForward(1000);
  expect(app.texts()).toContain("Available: 48.99999");
  await app.type("Amount","1");
  await app.press("Hold availability");await app.press("Max");
  expect(app.texts()).toContain("Checking balance…");
  await app.clear("Amount");
  await app.type("Amount","2");
  await app.press("Continue").catch(()=>undefined);
  expect(app.texts()).not.toContain("Choose recipient");
  await app.press("Release availability");await app.clock!.fastForward(500);
  expect(app.value("Amount")).toBe("2");
  await app.press("Max");await app.clock!.fastForward(500);
  expect(app.value("Amount")).toBe("48.99999");
  await app.press("Continue");
  expect(app.texts()).toContain("Choose recipient");
});

test("Offline Send retires Max and ignores a late availability reply",async()=>{
  const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
  await app.press("Open funded Send");await app.clock!.fastForward(1000);
  await app.type("Amount","1");
  await app.press("Hold availability");await app.press("Max");
  await app.setNetworkState({kind:"none"});
  await app.press("Release availability");await app.clock!.fastForward(500);
  expect(app.value("Amount")).toBe("1");
  expect(app.texts()).not.toContain("Available: 48.99999");
  await app.press("Continue").catch(()=>undefined);
  expect(app.texts()).not.toContain("Choose recipient");
  await app.setNetworkState({kind:"wifi"});await app.clock!.fastForward(1000);
  expect(app.texts()).toContain("Available: 48.99999");
});

test("Send selects spendable credit only for an empty automatic draft",async()=>{
  const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
  await app.press("Open funded Send");await app.clock!.fastForward(1000);
  await app.press("Only credit available");await app.press("Fixture switch node");
  await app.clock!.fastForward(1000);
  expect(app.texts()).toContain("USD");
  expect(app.texts()).toContain("Available: 48.99999");
});

test("A late credit default never reinterprets an XLM amount",async()=>{
  const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
  await app.press("Open funded Send");await app.clock!.fastForward(1000);
  await app.press("Only credit available");await app.press("Hold availability");
  await app.press("Fixture switch node");await app.clock!.fastForward(500);
  await app.type("Amount","2");await app.press("Release availability");await app.clock!.fastForward(500);
  expect(app.value("Amount")).toBe("2");
  expect(app.texts()).not.toContain("USD");
  expect(app.texts()).toContain("Available: 0");
});

for(const draft of ["automatic","typed","pinned"]){
  test("Send payer switch respects "+draft+" credit selection",async()=>{
    const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
    await app.press("Open funded Send");await app.clock!.fastForward(1000);
    await app.press("Only credit available");await app.press("Fixture switch node");
    await app.clock!.fastForward(1000);
    expect(app.texts()).toContain("USD");
    if(draft==="typed")await app.type("Amount","2");
    if(draft==="pinned"){
      await app.press("Select asset");
      await app.press("Done");
    }
    await app.press("Fixture switch account");await app.clock!.fastForward(1000);
    expect(app.texts()).toContain("Fixture selected Alternate synthetic");
    expect(app.texts()).toContain("Available: 78.99999");
    expect(app.value("Amount")).toBe(draft==="typed"?"2":"");
    if(draft==="automatic"){
      expect(app.texts()).not.toContain("USD");
      expect(app.texts()).toContain("XLM");
    }else expect(app.texts()).toContain("USD");
  });
}
