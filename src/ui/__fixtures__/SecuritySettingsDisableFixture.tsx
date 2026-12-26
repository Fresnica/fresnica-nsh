import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { FresnicaUiProvider, enUS, themes } from "fresnica-ui-nsh";
import { SecureStorage } from "nsh-secure-storage";
import { SecuritySettingsPage } from "../../screens/SettingsScreen";
import { FresnicaButton } from "../components";
import {
  biometricTxSigningEnabled,
  bootstrapWallet,
  createProtectedWallet,
  saveGeneratedWallet,
  setAppLockEnabled,
  setBiometricTxSigningEnabled,
  setLocalAuthForTest,
  setSecureStoreForTest,
} from "../../state/wallet";

const WALLET_NAME = "DisableFlowFixture";
const PASS = "disable-flow-synthetic-passphrase";

function Fixture() {
  const ready = signal(false);
  const failed = signal("");
  const failDelete = signal(false);
  void (async () => {
    try {
      await bootstrapWallet();
      await setAppLockEnabled(false);
      const backing = SecureStorage.memory();
      setSecureStoreForTest({
        read: (args) => backing.read(args),
        write: (args) => backing.write(args),
        containsKey: (args) => backing.containsKey(args),
        delete: async (args) => {
          if (failDelete()) throw new Error("simulated-delete-failure");
          return backing.delete(args);
        },
      });
      setLocalAuthForTest({
        isDeviceSupported: async () => true,
        canCheckBiometrics: async () => true,
        authenticate: async () => true,
        stopAuthentication: async () => true,
      });
      const draft = createProtectedWallet(WALLET_NAME, PASS, "12", PASS, false);
      if (!draft || !saveGeneratedWallet(draft, null)) throw new Error("fixture-create-failed");
      await setBiometricTxSigningEnabled(true, PASS);
      if (!biometricTxSigningEnabled()) throw new Error("fixture-enable-failed");
      ready.set(true);
    } catch (err) {
      failed.set(err instanceof Error ? err.message : String(err));
    }
  })();
  return (
    <FresnicaUiProvider theme={themes.light} locale={enUS}>
      <View style={{ flex: 1 }}>
        <If when={ready()} else={<Text>{failed() ? `Fixture error: ${failed()}` : "Preparing disable fixture"}</Text>}>
          <Text>{`Fixture ready bio=${String(biometricTxSigningEnabled())}`}</Text>
          <FresnicaButton label="Toggle delete failure" onPress={() => failDelete.set(!failDelete())} />
          <SecuritySettingsPage />
        </If>
      </View>
    </FresnicaUiProvider>
  );
}

mount(() => <Window id="main">{() => <Fixture />}</Window>);
