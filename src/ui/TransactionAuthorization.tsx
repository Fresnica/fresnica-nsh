import { Text, View, cleanup, effect, lifecycle, signal } from "nsh";
import {
  canUsePassphraseAfterBiometricError,
  mayChoosePassphraseAfterBiometricError,
  reviewAuthorizationRemaining,
  stampReviewAuthorization,
  type ReviewAuthorizationStamp,
} from "../core/reviewAuthorization";
import {authorizationErrorText} from "../core/transactionErrorPresentation";
import { t } from "../i18n";
import { activeTab, activityStack, homeStack, type HomeRoute } from "../state/navigation";
import { appLocked, appTheme, canUseBiometricTxSigning, network, selectedWallet, walletSigningEpoch } from "../state/wallet";
import { BottomSheet, FieldInput, FresnicaButton } from "./components";

type TransactionReviewRoute = HomeRoute | "activity" | "walletconnect";

export function signingReviewContext(route: TransactionReviewRoute): string | null {
  const wallet = selectedWallet();
  const net = network();
  const correctRoute = route === "activity"
    ? activeTab() === "activity" && activityStack.routes().at(-1) === route
    : route === "walletconnect" || (activeTab() === "home" && homeStack.routes().at(-1) === route);
  return wallet?.protected && !appLocked() && correctRoute
    ? JSON.stringify([net, wallet.name, wallet.address, walletSigningEpoch()])
    : null;
}

export function bindReviewAuthorization(
  route: TransactionReviewRoute,
  initialScope: string | null,
  nativeReview: { network: string; source?: string; expiresAtUnixSeconds?: number | null },
): ReviewAuthorizationStamp | null {
  if (initialScope !== signingReviewContext(route) || nativeReview.network !== network() ||
      nativeReview.source !== selectedWallet()?.address || lifecycle() === "background") return null;
  return stampReviewAuthorization(initialScope, nativeReview.expiresAtUnixSeconds, Date.now(), performance.now());
}

interface BiometricAttempt {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

type AuthorizationOperation = Promise<void>;

export function createTransactionAuthorization<R extends { authorization: ReviewAuthorizationStamp }>(
  options: {
    route: TransactionReviewRoute;
    retireOnBackground?: boolean;
    biometricEligible?: () => boolean;
    review: () => R | null;
    isReviewCurrent?: (review: R) => boolean;
    setBusy: (value: boolean) => void;
    error: () => string | null;
    setError: (value: string | null) => void;
    formatError?: (error:unknown)=>string;
    retire: (expired: boolean) => void;
    useBiometrics: (review: R, attempt: BiometricAttempt) => AuthorizationOperation;
    usePassphrase: (review: R, passphrase: string) => AuthorizationOperation;
  },
) {
  const passphrase = signal("");
  const shown = signal(false);
  const failedBiometricReview = signal<R | null>(null);
  const pending = signal(false);
  let auth: AbortController | null = null;
  let disposed = false;

  const close = () => {
    if (pending()) return;
    passphrase.set("");
    shown.set(false);
    options.setError(null);
  };
  function remaining(review: R): number {
    return reviewAuthorizationRemaining(review.authorization, Date.now(), performance.now());
  }
  function current(review: R): boolean {
    return !disposed && lifecycle() !== "background" && options.review() === review &&
      signingReviewContext(options.route) === review.authorization.scope && remaining(review) > 0 &&
      (options.isReviewCurrent?.(review) ?? true);
  }
  function retire(review: R, expired: boolean) {
    if (disposed || options.review() !== review) return;
    auth?.abort();
    shown.set(false);
    passphrase.set("");
    failedBiometricReview.set(null);
    options.retire(expired);
    if (expired) options.setError(t("passphrase.review.expired"));
  }

  effect(() => {
    const review = options.review();
    const scope = signingReviewContext(options.route);
    const foreground = lifecycle() !== "background";
    if (!review) {
      if (auth) auth.abort();
      queueMicrotask(() => {
        if (disposed || options.review()) return;
        passphrase.set("");
        shown.set(false);
        failedBiometricReview.set(null);
      });
      return;
    }
    if (scope !== review.authorization.scope) {
      queueMicrotask(() => { if (signingReviewContext(options.route) !== review.authorization.scope) retire(review, false); });
      return;
    }
    if (!foreground) {
      // An OS biometric dialog may make us inactive; only actual background retires its approval.
      auth?.abort();
      queueMicrotask(() => {
        if (disposed || options.review() !== review) return;
        if (options.retireOnBackground) { retire(review, false); return; }
        passphrase.set("");
        shown.set(false);
      });
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    function checkExpiry() {
      if (!review || disposed || options.review() !== review) return;
      const ms = remaining(review);
      if (ms <= 0) retire(review, true);
      else timer = setTimeout(checkExpiry, Math.min(ms, 30_000));
    }
    timer = setTimeout(checkExpiry, Math.max(0, Math.min(remaining(review), 30_000)));
    return () => { if (timer !== null) clearTimeout(timer); };
  });
  cleanup(() => {
    disposed = true;
    auth?.abort();
  });

  async function run(method: "biometric" | "passphrase") {
    const review = options.review();
    if (!review || pending() || !current(review)) return;
    const controller = new AbortController();
    if (method === "biometric") auth = controller;
    const isCurrent = () => current(review) && !controller.signal.aborted;
    options.setError(null);
    pending.set(true);
    options.setBusy(true);
    try {
      if (method === "biometric") {
        await options.useBiometrics(review, { signal: controller.signal, isCurrent });
      } else {
        await options.usePassphrase(review, passphrase());
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (method === "biometric") {
        if (mayChoosePassphraseAfterBiometricError(error)) failedBiometricReview.set(review);
        if (canUsePassphraseAfterBiometricError(error)) {
          shown.set(true);
          return;
        }
      }
      options.setError(options.formatError?.(error)??authorizationErrorText(error,t));
    } finally {
      if (auth === controller) auth = null;
      if (!disposed) {
        pending.set(false);
        options.setBusy(false);
        if (options.review() !== review) {
          passphrase.set("");
          shown.set(false);
          failedBiometricReview.set(null);
        }
      }
    }
  }

  function openPassphrase() {
    const review = options.review();
    if (!review || pending() || !current(review)) return;
    options.setError(null);
    shown.set(true);
  }
  function confirm() {
    const review = options.review();
    if (!review || shown() || pending() || !current(review)) return;
    if (options.biometricEligible?.() ?? canUseBiometricTxSigning()) void run("biometric");
    else openPassphrase();
  }

  // Reading these accessors in the view keeps busy, fallback and sheet state reactive.
  return {
    confirm,
    openPassphrase,
    canOfferPassphrase: () => {
      const review = options.review();
      return review !== null && failedBiometricReview() === review && current(review) && !shown() && !pending();
    },
    canConfirm: () => {
      const review = options.review();
      return review !== null && current(review) && !shown() && !pending();
    },
    sheet: {
      open: shown,
      busy: pending,
      error: options.error,
      passphrase,
      close,
      submit: () => {
        if (shown() && passphrase().length > 0) void run("passphrase");
      },
    },
  };
}

type AuthorizationSheetProps = ReturnType<typeof createTransactionAuthorization>["sheet"];

export function TransactionAuthorizationSheet(props: AuthorizationSheetProps) {
  return (
    <BottomSheet sensitive open={props.open()} title={t("passphrase.prompt.title")} onClose={props.close}>
      <TransactionAuthorizationFields {...props} />
    </BottomSheet>
  );
}

export function TransactionAuthorizationFields(props: AuthorizationSheetProps) {
  return (
    <View style={{ gap: 12 }}>
      <FieldInput
        label={t("send.authorization.appPassphrase")}
        placeholder={t("common.enterWalletPasscode")}
        value={props.passphrase()}
        masked={true}
        onChange={(value) => { if (!props.busy()) props.passphrase.set(value); }}
      />
      <If when={props.error()}>
        {(error) => <Text style={{ color: appTheme().colors.negative }}>{error()}</Text>}
      </If>
      <FresnicaButton
        label={t("passphrase.prompt.sign")}
        icon="shieldCheck"
        disabled={props.busy() || props.passphrase().length === 0}
        onPress={props.submit}
      />
    </View>
  );
}
