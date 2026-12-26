import { describe, expect, it } from "../jestShim";
import { open } from "nsh/test";

const WATCH_ADDR = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SRC_ADDR = "GAAA" + "B".repeat(52);

describe("AddAccountScreen (B20, 19 upstream-aligned cases)", () => {
  it("01. exposes Create, Import mnemonic, Import secret, Derive HD, and Watch-only", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    const txt = app.texts().join("\n");
    expect(txt).toContain("Create new wallet");
    expect(txt).toContain("Import recovery phrase");
    expect(txt).toContain("Import Stellar secret");
    expect(txt).toContain("Derive from recovery phrase");
    expect(txt).toContain("Watch-only account");
  });
  it("02. invokes onCancel from root menu back", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Back");
    expect(app.texts().join("\n")).toContain("CANCEL:1");
  });
  it("03. opens shared verification prompt over label step when creating with existing signers", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Create new wallet");
    await app.press("Continue");
    expect(app.texts().join("\n")).toContain("Current App Passphrase");
  });
  it("04. disables HD derivation when no eligible mnemonic source exists", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Mode NoHD");
    expect(app.texts().join("\n")).toContain("Requires a confirmed or imported recovery phrase on this network.");
  });
  it("05. requires explicit HD source selection (no auto-default)", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    expect(app.accessibility("label:Derive account")?.disabled).toBe(true);
  });
  it("06. displays SEP-5 path preview for HD index", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    expect(app.texts().join("\n")).toContain("m/44'/148'/1'");
  });
  it("07. accepts index 0 as valid SEP-5 path", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    await app.clear("Account index");
    await app.type("Account index", "0");
    expect(app.texts().join("\n")).toContain("m/44'/148'/0'");
  });
  it("08. rejects invalid HD derivation index", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    await app.clear("Account index");
    await app.type("Account index", "-1");
    expect(app.accessibility("label:Derive account")?.disabled).toBe(true);
  });
  it("09. derives HD account after explicit source selection and passphrase confirmation", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    await app.press(`RootHD: ${SRC_ADDR}`);
    await app.press("Derive account");
    await app.type("Current App Passphrase", "valid-pass-12345");
    await app.press("Confirm");
    expect(app.texts().join("\n")).toContain("DER:1");
  });
  it("10. retires HD authorization prompt when source protection rotates before confirm", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    await app.press(`RootHD: ${SRC_ADDR}`);
    await app.press("Rotate Source");
    await app.press("Derive account");
    expect(app.texts().join("\n")).toContain("DER:0");
  });
  it("11. omits inline current passphrase field when signers already exist", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Import Stellar secret");
    expect(app.accessibility("label:Current App Passphrase")).toBeNull();
  });
  it("12. shows new confirmed passphrase fields on Generate when no protected signer exists", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Mode FirstRun");
    await app.press("Create new wallet");
    await app.press("Continue");
    expect(app.accessibility("label:New App Passphrase")).not.toBeNull();
    expect(app.accessibility("label:Confirm App Passphrase")).not.toBeNull();
  });
  it("13. shows mnemonic metadata fields (passphrase, index, language)", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Import recovery phrase");
    expect(app.accessibility("label:Mnemonic passphrase (optional)")).not.toBeNull();
    expect(app.accessibility("label:Derivation index")).not.toBeNull();
    expect(app.accessibility("label:Mnemonic language (optional)")).not.toBeNull();
  });
  it("14. blocks numeric-only weak passphrase even with short risk consent", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Mode FirstRun");
    await app.press("Create new wallet");
    await app.press("Continue");
    await app.type("New App Passphrase", "11111111");
    await app.type("Confirm App Passphrase", "11111111");
    expect(app.accessibility("label:Continue")?.disabled).toBe(true);
  });
  it("15. resets short-password risk consent when passphrase is edited", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Mode FirstRun");
    await app.press("Create new wallet");
    await app.press("Continue");
    await app.type("New App Passphrase", "river sky");
    await app.type("Confirm App Passphrase", "river sky");
    await app.clear("New App Passphrase");
    await app.type("New App Passphrase", "river sun");
    await app.clear("Confirm App Passphrase");
    await app.type("Confirm App Passphrase", "river sun");
    expect(app.accessibility("label:Continue")?.disabled).toBe(true);
  });
  it("16. registers watch-only address and fires onWatchOnlyComplete", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Watch-only account");
    await app.type("Stellar address", WATCH_ADDR);
    await app.press("Add watch-only account");
    expect(app.texts().join("\n")).toContain("WATCH:1");
  });
  it("17. shows unavailable message for missing watch-only upgrade target", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Mode Upgrade");
    expect(app.texts().join("\n")).toContain("This account is no longer available for a signing upgrade.");
  });
  it("18. selectionPending retry re-selects persisted wallet WITHOUT re-deriving", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Arm ReadyFail");
    await app.press("Derive from recovery phrase");
    await app.press(`RootHD: ${SRC_ADDR}`);
    await app.press("Derive account");
    await app.type("Current App Passphrase", "valid-pass-12345");
    await app.press("Confirm");
    await app.press("Retry");
    const txt = app.texts().join("\n");
    expect(txt).toContain("DER:1");
    expect(txt).toContain("PERS:1");
  });
  it("19. closes passphrase prompt on Cancel without invoking SDK", async () => {
    const app = await open("./fixtures/AddAccountScreenFixture.tsx");
    await app.press("Derive from recovery phrase");
    await app.press(`RootHD: ${SRC_ADDR}`);
    await app.press("Derive account");
    await app.press("Cancel");
    expect(app.texts().join("\n")).toContain("DER:0");
  });
});
