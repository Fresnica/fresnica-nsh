// Adapted from ref-mobile/src/capabilities/dapp-interaction/{dappAssetRequest,dappContractTracking}.ts
// and ref-mobile/src/features/dapps/{createDappAssetRequest,createDappContractTracking}.ts.
// All mutations require a verified native trusted document lease, exact account/network scope,
// and explicit user review & authorization.

import type { ContractTokenRecord, SubmitResult, TrustlineReview } from "../types";
import type { DappPublicSelection, DappSignCompletion } from "./ref/freighterSession";

const CONTRACT_ID_RE = /^C[A-Z2-7]{55}$/;
const PUBLIC_KEY_RE = /^G[A-Z2-7]{55}$/;
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;

export function validateDappContractId(raw: string): string | null {
  const id = raw.trim().toUpperCase();
  return CONTRACT_ID_RE.test(id) ? id : null;
}

export type ValidatedDappClassicAsset = Readonly<{
  code: string;
  issuer: string;
  canonicalAsset: string;
  resultContractId: string;
}>;

export function validateDappClassicAsset(
  rawCode: string,
  rawIssuer: string,
  rawContractId?: string,
): ValidatedDappClassicAsset | null {
  const code = rawCode.trim();
  const issuer = rawIssuer.trim().toUpperCase();
  if (!ASSET_CODE_RE.test(code) || !PUBLIC_KEY_RE.test(issuer)) {
    return null;
  }
  let validatedContract: string | undefined;
  if (rawContractId !== undefined && rawContractId.trim() !== "") {
    const cid = validateDappContractId(rawContractId);
    if (!cid) return null;
    validatedContract = cid;
  }
  const canonicalAsset = `${code}:${issuer}`;
  return Object.freeze({
    code,
    issuer,
    canonicalAsset,
    resultContractId: validatedContract ?? canonicalAsset,
  });
}

export function reviewMatchesRequestedTrustline(
  review: TrustlineReview,
  requested: ValidatedDappClassicAsset,
): boolean {
  if (review.operation.toLowerCase() !== "add") return false;
  const asset = review.asset.trim();
  if (asset === requested.canonicalAsset) return true;
  const parts = asset.split(":");
  return parts.length === 2 && parts[0] === requested.code && parts[1].toUpperCase() === requested.issuer;
}

export type DappContractTrackingAdapterDeps = Readonly<{
  currentSelection: () => DappPublicSelection | undefined;
  trackContract: (contractId: string) => Promise<ContractTokenRecord>;
}>;

export function createDappContractTrackingAdapter(deps: DappContractTrackingAdapterDeps) {
  const selectionMatches = (expected: DappPublicSelection): boolean => {
    const cur = deps.currentSelection();
    return Boolean(
      cur &&
        cur.accountId === expected.accountId &&
        cur.address === expected.address &&
        cur.networkId === expected.networkId &&
        cur.networkPassphrase === expected.networkPassphrase,
    );
  };

  return {
    canReview(selection: DappPublicSelection, rawContractId: string): string | null {
      if (!selectionMatches(selection)) return null;
      return validateDappContractId(rawContractId);
    },
    async execute(
      selection: DappPublicSelection,
      rawContractId: string,
      isCurrent: () => boolean,
    ): Promise<DappSignCompletion> {
      const contractId = validateDappContractId(rawContractId);
      if (!contractId || !isCurrent() || !selectionMatches(selection)) {
        return { status: "failed", error: "asset-failed" };
      }
      try {
        const record = await deps.trackContract(contractId);
        if (!isCurrent() || !selectionMatches(selection) || record.contractId !== contractId) {
          return { status: "failed", error: "asset-failed" };
        }
        return { status: "asset-added", contractId: record.contractId };
      } catch {
        return { status: "failed", error: "asset-failed" };
      }
    },
  };
}

export type PreparedDappAssetReview = Readonly<{
  prepId: string;
  review: TrustlineReview;
  asset: ValidatedDappClassicAsset;
}>;

export type DappAssetRequestAdapterDeps = Readonly<{
  currentSelection: () => DappPublicSelection | undefined;
  canSignCurrent: () => boolean;
  prepareAddTrustline: (canonicalAsset: string) => Promise<{ prepId: string; review: TrustlineReview }>;
  submitWithPasscode: (prepId: string, passcode: string, summary: string) => Promise<SubmitResult>;
  submitWithBiometrics?: (prepId: string, summary: string) => Promise<SubmitResult>;
}>;

export function mapTrustlineSubmitToDappCompletion(
  result: SubmitResult,
  resultContractId: string,
): DappSignCompletion {
  if (result.status === "uncertain") {
    return { status: "failed", error: "submission-uncertain" };
  }
  return { status: "asset-added", contractId: resultContractId };
}

export function createDappAssetRequestAdapter(deps: DappAssetRequestAdapterDeps) {
  const selectionMatches = (expected: DappPublicSelection): boolean => {
    const cur = deps.currentSelection();
    return Boolean(
      deps.canSignCurrent() &&
        cur &&
        cur.accountId === expected.accountId &&
        cur.address === expected.address &&
        cur.networkId === expected.networkId &&
        cur.networkPassphrase === expected.networkPassphrase,
    );
  };

  return {
    async prepare(
      selection: DappPublicSelection,
      request: Readonly<{ code: string; issuer: string; contractId?: string }>,
      isCurrent: () => boolean,
    ): Promise<PreparedDappAssetReview | null> {
      const asset = validateDappClassicAsset(request.code, request.issuer, request.contractId);
      if (!asset || !isCurrent() || !selectionMatches(selection)) return null;
      try {
        const prepared = await deps.prepareAddTrustline(asset.canonicalAsset);
        if (
          !isCurrent() ||
          !selectionMatches(selection) ||
          !prepared.prepId ||
          !reviewMatchesRequestedTrustline(prepared.review, asset)
        ) {
          return null;
        }
        return Object.freeze({ prepId: prepared.prepId, review: prepared.review, asset });
      } catch {
        return null;
      }
    },

    async submitPasscode(
      selection: DappPublicSelection,
      prepared: PreparedDappAssetReview,
      passcode: string,
      isCurrent: () => boolean,
    ): Promise<DappSignCompletion> {
      if (!passcode.trim() || !isCurrent() || !selectionMatches(selection)) {
        return { status: "failed", error: "asset-failed" };
      }
      const res = await deps.submitWithPasscode(
        prepared.prepId,
        passcode,
        `Add ${prepared.asset.code}`,
      );
      if (!isCurrent() || !selectionMatches(selection)) {
        return { status: "failed", error: "asset-failed" };
      }
      return mapTrustlineSubmitToDappCompletion(res, prepared.asset.resultContractId);
    },

    async submitBiometrics(
      selection: DappPublicSelection,
      prepared: PreparedDappAssetReview,
      isCurrent: () => boolean,
    ): Promise<DappSignCompletion> {
      if (!deps.submitWithBiometrics || !isCurrent() || !selectionMatches(selection)) {
        return { status: "failed", error: "asset-failed" };
      }
      const res = await deps.submitWithBiometrics(prepared.prepId, `Add ${prepared.asset.code}`);
      if (!isCurrent() || !selectionMatches(selection)) {
        return { status: "failed", error: "asset-failed" };
      }
      return mapTrustlineSubmitToDappCompletion(res, prepared.asset.resultContractId);
    },
  };
}
