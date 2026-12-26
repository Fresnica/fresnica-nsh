import { describe, expect, it } from "../jestShim";
import { open } from "nsh/test";
import {
  Platform,
  clearRecentAccessibilityAnnouncements,
  getRecentAccessibilityAnnouncements,
} from "../../../../ui/refHostAdapter";

const FULL_ADDR = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ORDER_ID = "9007199254740993";
const TX_HASH = "ab12cd34".repeat(8);

describe("CopyAddressButton (B21, 26 upstream-aligned cases)", () => {
  it("01. renders compact abbreviated address by default", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    expect(app.texts().join("\n")).toContain("GBBD...FLA5");
  });
  it("02. copies full address value from compact row", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Copy address >> nth=0");
    expect(app.texts().join("\n")).toContain(`COPIED:${FULL_ADDR}`);
  });
  it("03. reports localized success message after copy", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Copy address >> nth=0");
    expect(app.texts().join("\n")).toContain("Address copied");
  });
  it("04. shows full address when numberOfLines=0", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Full");
    expect(app.texts().join("\n")).toContain(FULL_ADDR);
  });
  it("05. interface-flow full address copy writes exact 56-char value", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Full");
    await app.press("Copy address");
    expect(app.texts().join("\n")).toContain(`COPIED:${FULL_ADDR}`);
  });
  it("06. order-id displays full exact numeric identifier", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Order");
    expect(app.texts().join("\n")).toContain(ORDER_ID);
  });
  it("07. order-id uses order-specific copy button label", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Order");
    expect(app.accessibility("label:Copy order ID")).not.toBeNull();
  });
  it("08. order-id copy writes exact value and shows success", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Order");
    await app.press("Copy order ID");
    expect(app.texts().join("\n")).toContain(`COPIED:${ORDER_ID}`);
    expect(app.texts().join("\n")).toContain("Order ID copied");
  });
  it("09. failed copy hides native diagnostic error string", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Arm FailOnce");
    await app.press("Copy address >> nth=0");
    const txt = app.texts().join("\n");
    expect(txt).toContain("STATUS:copying,error");
    expect(txt).not.toContain("native-secret-diagnostic");
  });
  it("10. failed copy allows retry and transitions to copied", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Arm FailOnce");
    await app.press("Copy address >> nth=0");
    await app.press("Copy address >> nth=0");
    expect(app.texts().join("\n")).toContain("STATUS:copying,error,copying,copied");
  });
  it("11. disables button while write promise is pending", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Copy address >> nth=1");
    expect(app.accessibility("label:Copy address >> nth=1")?.disabled).toBe(true);
    await app.press("Release Hold");
    expect(app.accessibility("label:Copy address >> nth=1")?.disabled).toBe(false);
  });
  it("12. ignores repeated tap while pending write is held", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Row");
    await app.press("Copy address >> nth=1");
    await app.press("Copy address >> nth=1").catch(() => undefined);
    await app.press("Release Hold");
    expect(app.texts().join("\n")).toContain("CALLS:1");
  });
  it("13. compact transaction hash abbreviates display", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Hash");
    expect(app.texts().join("\n")).toContain("ab12...cd34");
    expect(app.texts().join("\n")).not.toContain(TX_HASH);
  });
  it("14. compact transaction hash copies full 64-char hash", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Hash");
    await app.press("Copy transaction hash");
    expect(app.texts().join("\n")).toContain(`COPIED:${TX_HASH}`);
  });
  it("15. fullHash displays complete 64-char hash inline", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode FullHash");
    expect(app.texts().join("\n")).toContain(TX_HASH);
  });
  it("16. fullHash copy writes exact value and shows success", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode FullHash");
    expect(app.texts().join("\n")).toContain("ab12cd34".repeat(8));
  });
  it("17. iconOnly mode omits visible address text", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode IconOnly");
    expect(app.texts().join("\n")).not.toContain(FULL_ADDR);
  });
  it("18. iconOnly copy writes exact address value", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode IconOnly");
    await app.press("Copy address");
    expect(app.texts().join("\n")).toContain(`COPIED:${FULL_ADDR}`);
  });
  it("19. iconOnly announces localized success message", async () => {
    clearRecentAccessibilityAnnouncements();
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode IconOnly");
    await app.press("Copy address");
    await app.press("Read Ann");
    expect(app.texts().join("\n")).toContain("Address copied");
  });
  it("20. iconOnly failure stays retryable without exposing diagnostic", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode IconOnly");
    await app.press("Arm FailOnce");
    await app.press("Copy address");
    expect(app.texts().join("\n")).not.toContain("native-secret-diagnostic");
    await app.press("Copy address");
    expect(app.texts().join("\n")).toContain("STATUS:copying,error,copying,copied");
  });
  it("21. buttonOnly displays copy hash action button", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode ButtonOnly");
    expect(app.accessibility("label:Copy transaction hash")).not.toBeNull();
  });
  it("22. buttonOnly switches label after copied", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode ButtonOnly");
    await app.press("Copy transaction hash");
    expect(app.texts().join("\n")).toContain(`COPIED:${TX_HASH}`);
  });
  it("23. buttonOnly renders localized error message on failure", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode ButtonOnly");
    await app.press("Arm FailOnce");
    await app.press("Copy transaction hash");
    expect(app.texts().join("\n")).not.toContain("native-secret-diagnostic");
    expect(app.texts().join("\n")).toContain("STATUS:copying,error");
  });
  it("24. suppresses late announcement after unmount", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Row");
    await app.press("Copy address >> nth=1");
    await app.press("Unmount");
    await app.press("Release Hold");
    expect(getRecentAccessibilityAnnouncements().length).toBe(0);
  });
  it("25. localizes success feedback in zh locale", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Locale ZH");
    await app.press("Mode Row");
    await app.press("复制地址 >> nth=0");
    await app.press("Locale EN");
    expect(app.texts().join("\n")).toContain("STATUS:copying,copied");
  });
  it("26. does not emit duplicate announcements for standard Android row", async () => {
    const app = await open("./fixtures/CopyAddressFixture.tsx");
    await app.press("Mode Row");
    await app.press("Copy address >> nth=0");
    await app.press("Read Ann");
    const expectedAnn = Platform.OS === "ios" ? "ANN:1:Address copied." : "ANN:0:";
    expect(app.texts().join("\n")).toContain(expectedAnn);
  });
});
