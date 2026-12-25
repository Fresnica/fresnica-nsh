import { test, expect } from "nsh/test";
import {
  createDappAssetRequestAdapter,
  createDappContractTrackingAdapter,
  validateDappClassicAsset,
  validateDappContractId,
} from "./dappAssetAdapter";
import type { DappPublicSelection } from "./ref/freighterSession";

const ADDR = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const CID = "C" + "A".repeat(55);

const SEL: DappPublicSelection = {
  accountId: "w1",
  address: ADDR,
  networkId: "stellar-mainnet",
  networkPassphrase: "Public Global Stellar Network ; September 2015",
  networkUrl: "https://horizon.stellar.org",
  revision: 1,
};

test("D08 validators reject malformed contract IDs, asset codes, and issuers", () => {
  expect(validateDappContractId(CID)).toBe(CID);
  expect(validateDappContractId("G" + "A".repeat(55))).toBe(null);
  expect(validateDappContractId("C123")).toBe(null);

  const ok = validateDappClassicAsset("USDC", ISSUER, CID);
  expect(ok?.canonicalAsset).toBe(`USDC:${ISSUER}`);
  expect(ok?.resultContractId).toBe(CID);
  expect(validateDappClassicAsset("TOO_LONG_ASSET_CODE", ISSUER)).toBe(null);
  expect(validateDappClassicAsset("USDC", "NOT_A_KEY")).toBe(null);
  expect(validateDappClassicAsset("USDC", ISSUER, "INVALID_CID")).toBe(null);
});

test("D08 contract tracking requires live document and exact account/network scope", async () => {
  let current: DappPublicSelection | undefined = SEL;
  let calls = 0;
  const adapter = createDappContractTrackingAdapter({
    currentSelection: () => current,
    trackContract: async (contractId) => {
      calls++;
      return {
        networkId: "stellar-mainnet" as const,
        accountAddress: ADDR,
        contractId,
        metadata: { name: "USD Coin", symbol: "USDC", decimals: 7 },
        trackedAt: 1,
        attemptedAt: 1,
        balanceUnavailable: false,
      };
    },
  });

  expect(adapter.canReview(SEL, CID)).toBe(CID);
  expect(await adapter.execute(SEL, CID, () => false)).toEqual({ status: "failed", error: "asset-failed" });
  expect(calls).toBe(0);

  // Live success
  expect(await adapter.execute(SEL, CID, () => true)).toEqual({ status: "asset-added", contractId: CID });
  expect(calls).toBe(1);

  // Account switch invalidates
  current = { ...SEL, accountId: "w2" };
  expect(adapter.canReview(SEL, CID)).toBe(null);
  expect(await adapter.execute(SEL, CID, () => true)).toEqual({ status: "failed", error: "asset-failed" });
  expect(calls).toBe(1);
});

test("D08 classic add-asset prepares verified trustline, maps uncertain submissions, and rejects read-only or retired scope", async () => {
  let current: DappPublicSelection | undefined = SEL;
  let canSign = true;
  let submitted = 0;
  let nextStatus: "uncertain" | undefined = undefined;

  const adapter = createDappAssetRequestAdapter({
    currentSelection: () => current,
    canSignCurrent: () => canSign,
    prepareAddTrustline: async (canonicalAsset) => ({
      prepId: "prep-1",
      review: {
        operation: "add",
        asset: canonicalAsset,
        limit: "922337203685.4775807",
        feeXlm: "0.00001",
        network: "mainnet",
        source: ADDR,
        expiresAtUnixSeconds: null,
      },
    }),
    submitWithPasscode: async () => {
      submitted++;
      return { hash: "h1", ledger: 100, status: nextStatus };
    },
  });

  // Watch-only cannot prepare
  canSign = false;
  expect(await adapter.prepare(SEL, { code: "USDC", issuer: ISSUER }, () => true)).toBe(null);
  canSign = true;

  // Live prepare + submit
  const prepared = await adapter.prepare(SEL, { code: "USDC", issuer: ISSUER, contractId: CID }, () => true);
  expect(prepared?.prepId).toBe("prep-1");
  expect(await adapter.submitPasscode(SEL, prepared!, "valid-passphrase", () => true)).toEqual({
    status: "asset-added",
    contractId: CID,
  });
  expect(submitted).toBe(1);

  // Uncertain submission propagates submission-uncertain without claiming asset-added
  nextStatus = "uncertain";
  expect(await adapter.submitPasscode(SEL, prepared!, "valid-passphrase", () => true)).toEqual({
    status: "failed",
    error: "submission-uncertain",
  });

  // Retired document blocks submission
  expect(await adapter.submitPasscode(SEL, prepared!, "valid-passphrase", () => false)).toEqual({
    status: "failed",
    error: "asset-failed",
  });
  expect(submitted).toBe(2);
});
