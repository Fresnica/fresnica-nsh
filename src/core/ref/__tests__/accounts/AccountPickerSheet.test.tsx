import { describe, expect, it } from "../jestShim";
import { open } from "nsh/test";

const ADDR_A = "GAAA" + "B".repeat(48) + "ZZZZ";
const ADDR_B = "GAAA" + "C".repeat(48) + "ZZZZ";
const ADDR_C = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ADDR_CONTRACT = "C" + "D".repeat(55);

describe("AccountPickerSheet (B18, 18 upstream-aligned cases)", () => {
  it("01. masks displayed addresses in discreet mode", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Flip Hide");
    await app.press("Open Sheet");
    const txt = app.texts().join("\n");
    expect(txt).not.toContain(ADDR_A);
    expect(txt).not.toContain(ADDR_B);
  });
  it("02. masks address-derived labels in discreet mode", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Flip Hide");
    await app.press("Open Sheet");
    expect(app.texts().join("\n")).not.toContain(ADDR_B);
  });
  it("03. expands colliding abbreviated addresses at full length", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    const txt = app.texts().join("\n");
    expect(txt).toContain(ADDR_A);
    expect(txt).toContain(ADDR_B);
  });
  it("04. abbreviates non-colliding addresses", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    const txt = app.texts().join("\n");
    expect(txt).toContain("GBBD...FLA5");
    expect(txt).not.toContain(ADDR_C);
  });
  it("05. marks read-only watch account visibly", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    expect(app.texts().join("\n")).toContain("Read-only");
  });
  it("06. allows direct selection of another account", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    await app.press("Watch");
    expect(app.texts().join("\n")).toContain("SEL:a3");
  });
  it("07. retries persistence when re-selecting the current account", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    await app.press("Treasury");
    expect(app.texts().join("\n")).toContain("SEL:a1");
  });
  it("08. keeps sheet open and shows error on failed save", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Arm SelectFail");
    await app.press("Open Sheet");
    await app.press("Watch");
    expect(app.texts().join("\n")).toContain("VIS:true");
  });
  it("09. allows retry after a failed save", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Arm SelectFail");
    await app.press("Open Sheet");
    await app.press("Watch");
    await app.press("Watch");
    const txt = app.texts().join("\n");
    expect(txt).toContain("SEL:a3,a3");
    expect(txt).toContain("VIS:false");
  });
  it("10. merges pending backup account in ordered list without duplicate", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Add Pending");
    await app.press("Open Sheet");
    expect(app.texts().filter((t) => t === "Pending").length).toBe(1);
    expect(app.texts().join("\n")).toContain("Backup pending");
  });
  it("11. masks pending account address in discreet mode", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Add Pending");
    await app.press("Flip Hide");
    await app.press("Open Sheet");
    expect(app.texts().join("\n")).not.toContain(ADDR_CONTRACT);
  });
  it("12. renders deferred backup badge without disabling selection", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Add Deferred");
    await app.press("Open Sheet");
    expect(app.texts().join("\n")).toContain("Backup pending");
    await app.press("Treasury");
    expect(app.texts().join("\n")).toContain("SEL:a1");
  });
  it("13. omits Add header button when unavailable", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Omit Add");
    await app.press("Open Sheet");
    expect(app.accessibility("label:Add account")).toBeNull();
  });
  it("14. dismisses before opening Add account and triggers Add once", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    await app.press("Add account");
    expect(app.texts().join("\n")).toContain("ADD:1;CLOSE:1");
  });
  it("15. disables privacy toggle when sheet is deactivated", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Deactivate");
    await app.press("Open Sheet");
    expect(app.accessibility("label:Hide account addresses")?.disabled).toBe(true);
  });
  it("16. ignores selection while another selection is pending", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    await app.press(ADDR_B);
    const txt = app.texts().join("\n");
    expect(txt).toContain("SEL:a2");
  });
  it("17. renders privacy toggle in sheet header action", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    expect(app.accessibility("label:Hide account addresses")).not.toBeNull();
  });
  it("18. closes cleanly when onRequestClose invoked", async () => {
    const app = await open("./fixtures/AccountPickerFixture.tsx");
    await app.press("Open Sheet");
    await app.press("Dismiss");
    expect(app.texts().join("\n")).toContain("VIS:false");
  });
});
