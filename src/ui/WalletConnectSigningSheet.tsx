import { Text, View, effect, lifecycle, signal } from "nsh";
import { extractStrictHttpsOrigin } from "../core/dappBridgeScript";
import { stampReviewAuthorization, reviewAuthorizationRemaining } from "../core/reviewAuthorization";
import { t } from "../i18n";
import { appTheme, prepareDappTxReview, signReviewedExternalXdr,
  signReviewedExternalXdrWithBiometrics, statusBanner, type DappTxReviewPacket } from "../state/wallet";
import { isWcSignRequestCurrent, respondWcSignRequest, wcPendingSign,
  type WcPendingSignRequest } from "../state/walletConnect";
import { AppIcon, BottomSheet, FresnicaButton, ListRow, ReviewDetails } from "./components";
import { createTransactionAuthorization, signingReviewContext, TransactionAuthorizationFields }
  from "./TransactionAuthorization";

interface PendingReview {
  readonly entry: WalletConnectReviewSelection;
  readonly request: WcPendingSignRequest;
  readonly authorization: WcPendingSignRequest["authorization"];
  readonly packet: DappTxReviewPacket;
  readonly rows: { label: string; value: string }[];
}
function requestOrigin(req: WcPendingSignRequest) {
  return extractStrictHttpsOrigin(req.peerUrl) ?? "";
}
function displayValue(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
const DECODED_OPERATION_KINDS = new Set(["Payment", "CreateAccount", "ManageSellOffer", "ManageBuyOffer"]);

function reviewRows(req: WcPendingSignRequest, packet: DappTxReviewPacket): PendingReview["rows"] {
  const info = packet.inspected;
  const source = displayValue(info.sourceAccountDisplay ?? info.sourceAccount);
  const hash = displayValue(info.txHashHex);
  const fee = displayValue(info.feeStroops);
  const sequence = displayValue(info.sequence);
  const operations = info.operationDetails;
  if (!source || !hash || !fee || !sequence || !Array.isArray(operations) || operations.length === 0) {
    throw new Error(t("wc.reviewUnavailable"));
  }
  const rows = [
    { label: t("dapps.sign.origin"), value: requestOrigin(req) || t("wc.originUnavailable") },
    { label: t("dapps.network"), value: t(req.network === "mainnet" ? "network.mainnet" : "network.testnet") },
    { label: t("dapps.account"), value: `${req.walletName}\n${req.walletAddress}` },
    { label: t("dapps.sign.source"), value: source },
    { label: info.isFeeBump ? t("dapps.sign.outerFee") : t("dapps.sign.fee"), value: fee },
    { label: t("dapps.sign.sequence"), value: sequence },
    { label: t("dapps.sign.memo"), value: displayValue(info.memoType) || t("dapps.sign.none") },
    { label: t("dapps.sign.hash"), value: hash },
    ...(info.isFeeBump ? [
      { label: t("dapps.sign.feePayer"), value: displayValue(info.feeSourceDisplay ?? info.feeSource) },
      { label: t("dapps.sign.innerFee"), value: displayValue(info.innerFeeStroops) },
    ] : []),
  ];
  if (info.memoValue !== undefined && info.memoValue !== null) {
    rows.find((row) => row.label === t("dapps.sign.memo"))!.value =
      `${displayValue(info.memoType)}: ${displayValue(info.memoValue)}`;
  }
  if (info.timeBounds && typeof info.timeBounds === "object") {
    const bounds = info.timeBounds as { minTime?: unknown; maxTime?: unknown };
    rows.push({ label: t("dapps.sign.timeBounds"), value: `${displayValue(bounds.minTime)} – ${displayValue(bounds.maxTime)}` });
  }
  operations.forEach((operation, index) => {
    if (!operation || typeof operation !== "object" || typeof operation.summary !== "string" ||
        !DECODED_OPERATION_KINDS.has(operation.kind)) {
      throw new Error(t("wc.reviewUnavailable"));
    }
    // Only authorize operations the native decoder can describe. A kind alone is not a review.
    // Show full destination and asset identifiers, not just its abbreviated summary.
    const value = [
      operation.summary,
      displayValue(operation.destinationDisplay ?? operation.destination),
      displayValue(operation.asset),
      displayValue(operation.selling),
      displayValue(operation.buying),
      displayValue(operation.sourceAccount),
      displayValue(operation.price),
    ].filter(Boolean).join("\n");
    rows.push({ label: `${t("dapps.sign.operations")} ${index + 1}`, value });
  });
  return rows;
}

interface WalletConnectReviewSelection {
  readonly request: WcPendingSignRequest;
}

export function createWalletConnectReviewEntry() {
  return signal<WalletConnectReviewSelection | null>(null);
}

type EntryProps = { entry: ReturnType<typeof createWalletConnectReviewEntry> };

export function WalletConnectPendingReviewBanner(props: EntryProps) {
  const pending = () => {
    const req = wcPendingSign();
    return req && lifecycle() === "active" && isWcSignRequestCurrent(req) ? req : null;
  };
  return (
    <If when={pending()}>
      {(req) => (
        <View style={{
          backgroundColor: appTheme().colors.actionPrimarySubtle,
          borderBottomColor: appTheme().colors.separatorSubtle,
          borderBottomWidth: 1,
        }}>
          <ListRow
            title={t("wc.pendingReview")}
            value={t("wc.openReview")}
            navigation
            last
            accessibilityLabel={t("wc.pendingReview")}
            leading={<AppIcon name="fileText" size={20} color={appTheme().colors.actionPrimary} />}
            onPress={() => {
              // Hostname, peer name, wallet and transaction data belong only in the secured review.
              if (!props.entry() && pending() === req()) props.entry.set({ request: req() });
            }}
          />
        </View>
      )}
    </If>
  );
}

export function WalletConnectSigningSheet(props: EntryProps) {
  const review = signal<PendingReview | null>(null);
  const error = signal<string | null>(null);

  function complete(req: WcPendingSignRequest, signature: string | null) {
    void respondWcSignRequest(req, signature).catch(() => statusBanner.set(t("wc.replyFailed")));
  }

  function visibleEntry(): WalletConnectReviewSelection | null {
    const entry = props.entry();
    return entry && isWcSignRequestCurrent(entry.request) &&
      signingReviewContext("walletconnect") === entry.request.authorization.scope ? entry : null;
  }

  function closeReview() {
    props.entry.set(null);
    review.set(null);
    error.set(null);
  }

  // Retire invalid or detached requests even while only the banner, or no wallet surface, is visible.
  effect(() => {
    const req = wcPendingSign();
    const entry = props.entry();
    if (req && !isWcSignRequestCurrent(req)) {
      queueMicrotask(() => { if (wcPendingSign() === req) complete(req, null); });
    }
    if (entry && visibleEntry() !== entry) {
      queueMicrotask(() => { if (props.entry() === entry) closeReview(); });
    }
  });

  effect(() => {
    const entry = props.entry();
    if (!entry) return;
    const req = entry.request;
    queueMicrotask(() => {
      if (visibleEntry() !== entry) return;
      const origin = requestOrigin(req);
      // A peer URL is WalletConnect-supplied metadata; it is not native browser provenance.
      void prepareDappTxReview(req.xdr, origin, req).then((packet) => {
        if (visibleEntry() !== entry) return;
        if (!packet.reviewId || packet.origin !== origin || packet.wallet !== req.walletName || packet.network !== req.network) {
          throw new Error(t("wc.reviewUnavailable"));
        }
        const timeBounds = packet.inspected.timeBounds as { maxTime?: string } | null | undefined;
        const ledgerExpiry = Number(timeBounds?.maxTime ?? 0);
        const authorization = ledgerExpiry > 0
          ? stampReviewAuthorization(req.authorization.scope, ledgerExpiry, Date.now(), performance.now())
          : req.authorization;
        if (!Number.isSafeInteger(ledgerExpiry) || !authorization ||
            reviewAuthorizationRemaining(req.authorization, Date.now(), performance.now()) <= 0) {
          throw new Error(t("passphrase.review.expired"));
        }
        const expiry = {
          scope: authorization.scope,
          expiresAtMs: Math.min(authorization.expiresAtMs, req.authorization.expiresAtMs),
          monotonicDeadline: Math.min(authorization.monotonicDeadline, req.authorization.monotonicDeadline),
        };
        review.set({ entry, request: req, authorization: expiry, packet, rows: reviewRows(req, packet) });
      }).catch(() => {
        if (visibleEntry() === entry) error.set(t("wc.reviewUnavailable"));
      });
    });
  });

  // Expire requests even if their review could not open or did not finish decoding.
  effect(() => {
    const req = wcPendingSign();
    if (!req) return;
    const timeout = setTimeout(() => complete(req, null), Math.max(0, Math.min(
      req.authorization.expiresAtMs - Date.now(), req.authorization.monotonicDeadline - performance.now(),
    )));
    return () => clearTimeout(timeout);
  });

  const authorization = createTransactionAuthorization({
    route: "walletconnect",
    retireOnBackground: true,
    review,
    isReviewCurrent: (item) => visibleEntry() === item.entry,
    setBusy: () => undefined,
    error,
    setError: error.set,
    retire: () => { const req = review()?.request; if (req) complete(req, null); review.set(null); },
    usePassphrase: async (item, passphrase) => {
      if (visibleEntry() !== item.entry) return;
      try {
        const signed = signReviewedExternalXdr(item.packet.reviewId, passphrase, item.request.xdr, item.request);
        complete(item.request, signed.signedXdr);
      } catch {
        // Native review tickets are single-use, including failed attempts.
        complete(item.request, null);
        statusBanner.set(t("wc.reviewAgain"));
      }
    },
    useBiometrics: async (item, attempt) => {
      const signed = await signReviewedExternalXdrWithBiometrics(
        item.packet.reviewId, item.request.xdr, item.request.peerName, attempt, item.request,
      );
      if (attempt.isCurrent()) complete(item.request, signed.signedXdr);
    },
  });
  return (
    <BottomSheet sensitive open={visibleEntry() !== null} title={t("dapps.sign.txTitle")}
      onClose={() => {
        if (authorization.sheet.open()) { authorization.sheet.close(); return; }
        closeReview();
      }}>
      <View style={{ gap: 10 }}>
        <Text style={{ color: appTheme().colors.textSecondary }}>{t("wc.signOnlyNotice")}</Text>
        <If when={review()}>
          {(item) => (
            <View style={{ gap: 10 }}>
              <ReviewDetails title={item().request.peerName} rows={item().rows} />
              <Text style={{ color: appTheme().colors.textSecondary }}>
                {`${t("dapps.sign.riskTitle")}: ${t(`risk.level.${item().packet.riskLevel}`)}`}
              </Text>
              <Each of={item().packet.riskCodes} key={(code) => code}>
                {(code) => <Text style={{ color: appTheme().colors.warning }}>{t(`risk.${code()}`)}</Text>}
              </Each>
              <If when={item().packet.simulation?.status === "ok"}>
                <Text style={{ color: appTheme().colors.textSecondary }}>
                  {t("dapps.sign.simulationOk", {
                    events: item().packet.simulation?.eventsCount ?? 0,
                    auth: item().packet.simulation?.authCount ?? 0,
                  })}
                </Text>
              </If>
            </View>
          )}
        </If>
        <If when={authorization.sheet.open()}
          else={<View style={{ gap: 8 }}>
            <If when={error()}>{(message) => <Text style={{ color: appTheme().colors.negative }}>{message()}</Text>}</If>
            <FresnicaButton label={t("dapps.sign.approve")} onPress={authorization.confirm} disabled={!authorization.canConfirm()} />
            <If when={authorization.canOfferPassphrase()}>
              <FresnicaButton label={t("send.authorization.appPassphrase")} variant="secondary" onPress={authorization.openPassphrase} />
            </If>
          </View>}>
          <TransactionAuthorizationFields {...authorization.sheet} />
        </If>
        <FresnicaButton label={t("dapps.permission.reject")} variant="secondary" onPress={() => {
          const entry = visibleEntry();
          if (entry) complete(entry.request, null);
        }} />
      </View>
    </BottomSheet>
  );
}
