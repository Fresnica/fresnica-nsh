import {expect,open,test} from "nsh/test";
const destination="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const pay=(amount:string)=>`web+stellar:pay?destination=${destination}&amount=${amount}&memo_type=MEMO_ID&memo=42`;
test("OS payment waits for explicit payer choice, duplicate delivery does not reset, typed memo enters ordinary Send",async()=>{
 const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
 await app.press("Open funded Send");await app.clock!.fastForward(1000);
 await app.openWithUrl(pay("3"));await app.clock!.fastForward(500);
 expect(app.texts()).toContain("Choose a paying account");
 const checks=app.texts().find(text=>text.startsWith("Fixture checks "));
 expect(app.texts()).toContain("Fixture selected Funded synthetic");
 expect(app.texts()).toContain("Fixture balance 50");
 await app.openWithUrl(pay("3"));
 expect(app.texts()).toContain("Choose a paying account");
 expect(app.texts().find(text=>text.startsWith("Fixture checks "))).toBe(checks);
 await app.press("Alternate synthetic");await app.clock!.fastForward(500);
 expect(app.texts()).toContain("Fixture selected Alternate synthetic");
 expect(app.value("Amount")).toBe("3");expect(app.value("Memo (ID)")).toBe("42");
 expect(app.texts()).not.toContain("Payment request ready");
 expect(app.texts()).not.toContain("Submitted");
});
test("locked OS ingress keeps only latest request, expiry discards it, and tx is explicitly unsupported",async()=>{
 const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
 await app.press("Open funded Send");await app.clock!.fastForward(1000);
 await app.press("Fixture lock");
 await app.openWithUrl(pay("2"));await app.openWithUrl(pay("7"));
 expect(app.texts()).not.toContain("Payment request ready");
 await app.press("Fixture unlock");await app.clock!.fastForward(500);
 expect(app.texts()).toContain("7");

 await app.press("Dismiss");
 await app.press("Fixture lock");await app.openWithUrl(pay("8"));await app.clock!.fastForward(61000);
 await app.press("Fixture unlock");await app.clock!.fastForward(500);
 expect(app.texts()).not.toContain("Payment request ready");
 await app.openWithUrl("web+stellar:tx?xdr=not-authorized");
 expect(app.texts().join("\n")).toContain("This link uses a Stellar request feature Fresnica does not support here.");
 expect(app.texts()).not.toContain("Prepare Payment");
});

test("payer recheck failure leaves current wallet selected; locked capture retires on account or node change",async()=>{
 const app=await open("./__fixtures__/FundedSendFixture.tsx",{clock:{},height:2400,width:390});
 await app.press("Open funded Send");await app.clock!.fastForward(1000);
 await app.press("Fixture reject recheck");
 await app.openWithUrl(pay("3"));await app.clock!.fastForward(500);
 expect(app.texts()).toContain("Choose a paying account");
 await app.press("Alternate synthetic");await app.clock!.fastForward(500);
 expect(app.texts()).toContain("Fixture selected Funded synthetic");
 expect(app.texts().join("\n")).toContain("No verified account on this network can send this request.");
 await app.press("Dismiss");
 await app.press("Fixture lock");await app.openWithUrl(pay("4"));await app.press("Fixture switch account");
 await app.press("Fixture unlock");await app.clock!.fastForward(500);
 expect(app.texts()).not.toContain("Payment request ready");
 await app.press("Fixture lock");await app.openWithUrl(pay("5"));await app.press("Fixture switch node");
 await app.press("Fixture unlock");await app.clock!.fastForward(500);
 expect(app.texts()).not.toContain("Payment request ready");
});
