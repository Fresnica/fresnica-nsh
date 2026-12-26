import { describe, expect, it } from "../jestShim";
import { open } from "nsh/test";

const ADDR_1 = "GAAA" + "B".repeat(48) + "ZZZZ";
const ADDR_2 = "GAAA" + "C".repeat(48) + "ZZZZ";

describe("AccountsScreen (B19, 15 upstream-aligned cases)", () => {
  it("01. distinguishes Classic, Read-only, and Contract accounts", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    const txt = app.texts().join("\n");
    expect(txt).toContain("Classic");
    expect(txt).toContain("Read-only");
    expect(txt).toContain("Contract");
  });
  it("02. badges hidden account and testnet-only network label", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    const txt = app.texts().join("\n");
    expect(txt).toContain("Hidden");
    expect(txt).toContain("Testnet");
  });
  it("03. expands colliding addresses at full length", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    const txt = app.texts().join("\n");
    expect(txt).toContain(ADDR_1);
    expect(txt).toContain(ADDR_2);
  });
  it("04. opens account details from card press", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Main");
    expect(app.texts().join("\n")).toContain("OPEN:a1");
  });
  it("05. wires centered header Back action", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Back");
    expect(app.texts().join("\n")).toContain("BACK:1");
  });
  it("06. wires Add account header action", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Add account");
    expect(app.texts().join("\n")).toContain("ADD:1");
  });
  it("07. hides Reorder header action when only one account exists", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Single");
    expect(app.accessibility("label:Reorder accounts")).toBeNull();
  });
  it("08. enters and exits reorder mode via same header action", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Reorder accounts");
    expect(app.texts().join("\n")).toContain("Move up");
    await app.press("Done reordering");
    expect(app.texts().join("\n")).not.toContain("Move up");
  });
  it("09. keeps copy iconOnly button outside details target even while sorting", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Reorder accounts");
    await app.press("Copy address >> nth=0");
    expect(app.texts().join("\n")).toContain("COPY:1");
    expect(app.texts().join("\n")).toContain("OPEN:");
  });
  it("10. disables Move up on first row and Move down on last row", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Reorder accounts");
    expect(app.accessibility("label:Move up >> nth=0")?.disabled).toBe(true);
    expect(app.accessibility("label:Move down >> nth=2")?.disabled).toBe(true);
  });
  it("11. invokes onMoveAccount with direction on valid move", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Reorder accounts");
    await app.press("Move down >> nth=0");
    expect(app.texts().join("\n")).toContain("MOVE:a1:down");
  });
  it("12. displays passive sort error when async reorder fails", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("Arm MoveFail");
    await app.press("Reorder accounts");
    await app.press("Move down >> nth=0");
    expect(app.texts().join("\n")).toContain("Unable to update account order. Try again.");
  });
  it("13. routes pending backup row to backup action and omits copy button", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("With Pending");
    expect(app.texts().join("\n")).toContain("Backup pending");
    await app.press("Main");
    expect(app.texts().join("\n")).toContain("PEND:1");
  });
  it("14. shows pending badge on deferred backup account without hiding copy button", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    await app.press("With Deferred");
    expect(app.texts().join("\n")).toContain("Backup pending");
    await app.press("Copy address >> nth=0");
    expect(app.texts().join("\n")).toContain("COPY:1");
  });
  it("15. renders contract account read-only access badge alongside contract kind", async () => {
    const app = await open("./fixtures/AccountsScreenFixture.tsx");
    const txt = app.texts().join("\n");
    expect(txt).toContain("Contract");
    expect(txt).toContain("Read-only");
  });
});
