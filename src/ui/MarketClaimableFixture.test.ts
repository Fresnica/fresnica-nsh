import {expect,open,test} from "nsh/test";
const B="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
test("phase4 actual Markets screen uses live full order records and original directed pair search",async()=>{
 const app=await open("./__fixtures__/MarketClaimableFixture.tsx",{clock:{},width:390,height:1800});
 await app.press("Open markets");await app.clock!.fastForward(1000);
 expect(app.texts()).toContain("Offer read fresh");
 expect(app.texts()).toContain("XLM → USD:"+B);
 expect(app.texts()).toContain("USD:"+B+" → XLM");
 await app.type("Search orders","USD -> XLM");
 expect(app.texts()).not.toContain("XLM → USD:"+B);
 expect(app.texts()).toContain("USD:"+B+" → XLM");
});
test("phase4 actual Claimable screen advances locked predicate on 30s clock without navigation",async()=>{
 const app=await open("./__fixtures__/MarketClaimableFixture.tsx",{clock:{},width:390,height:1800});
 await app.press("Open claims");await app.clock!.fastForward(1000);
 expect(app.texts()).toContain("Claim read fresh");
 expect(app.texts().some(text=>text.includes("Locked"))).toBe(true);
 await app.press("Advance wall clock");
 expect(app.texts().some(text=>text.includes("Locked"))).toBe(true);
 await app.clock!.fastForward(30000);
 expect(app.texts().some(text=>text.includes("Claimable now"))).toBe(true);
 expect(app.texts().some(text=>text.includes("Locked"))).toBe(false);
});
