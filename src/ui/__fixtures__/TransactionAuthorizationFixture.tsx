import { Text, View, mount, signal } from "nsh";
import { homeStack } from "../../state/navigation";
import { biometricEnrolledNames, biometricTxSigningEnabled, canUseBiometricTxSigning, network, wallets } from "../../state/wallet";
import { FresnicaButton } from "../components";
import { bindReviewAuthorization, createTransactionAuthorization, signingReviewContext, TransactionAuthorizationSheet } from "../TransactionAuthorization";

const account = {
  name: "fixture",
  address: "public-fixture-identity",
  walletType: "classic",
  network: "testnet",
  protected: true,
} as const;

function Fixture() {
  const outcome = signal("not authorized");
  const error = signal<string | null>(null);
  const osBiometricsAvailable = signal(true);
  const mode = signal<"cancel" | "lockout" | "late">("cancel");
  const authorization = bindReviewAuthorization("send-form", signingReviewContext("send-form"), {
    network: "testnet", source: account.address,
    expiresAtUnixSeconds: Math.floor(Date.now() / 1000) + 60,
  })!;
  const review = signal<{ authorization: typeof authorization } | null>({ authorization });
  const controls = createTransactionAuthorization({
    route: "send-form",
    biometricEligible: () => osBiometricsAvailable() && canUseBiometricTxSigning(),
    review,
    setBusy: () => undefined,
    error,
    setError: (message) => error.set(message),
    retire: () => review.set(null),
    useBiometrics: async (_prep, attempt) => {
      if (mode() === "lockout") throw Object.assign(new Error("fixture lockout"), { code: "ERR_BIOMETRICS_LOCKED_OUT" });
      if (mode() === "late") {
        await new Promise<void>((resolve) => setTimeout(resolve, 60));
        if (attempt.isCurrent()) outcome.set("authorized");
        return;
      }
      throw Object.assign(new Error("fixture cancelled"), { code: "ERR_BIOMETRICS_CANCELLED" });
    },
    usePassphrase: async () => { outcome.set("authorized"); },
  });
  return (
    <View>
      <If when={review()}><Text>Review fixture</Text></If>
      <Text>{outcome()}</Text>
      <Text>{error()}</Text>
      <FresnicaButton label="Confirm fixture" onPress={controls.confirm} />
      <FresnicaButton label="Enable fixture biometric" onPress={() => { biometricEnrolledNames.set([account.name]); biometricTxSigningEnabled.set(true); }} />
      <FresnicaButton label="Make fixture biometrics unavailable" onPress={() => osBiometricsAvailable.set(false)} />
      <FresnicaButton label="Set fixture lockout" onPress={() => mode.set("lockout")} />
      <FresnicaButton label="Set fixture delay" onPress={() => mode.set("late")} />
      <FresnicaButton label="Replace fixture account" onPress={() => wallets.set([{ ...account, address: "changed-fixture-identity" }])} />
      <TransactionAuthorizationSheet {...controls.sheet} />
    </View>
  );
}

network.set("testnet");
wallets.set([account]);
homeStack.push("send-form");
mount(() => <Fixture />);
