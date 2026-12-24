// RN -> NSH port of SessionUnlockScreen: opaque, themed fallback; do not
// mount live wallet content behind the lock screen to imitate native blur.
import { Image, Scroll, Text, View, effect, lifecycle, signal } from "nsh";
import { shouldOfferWalletPassphrase } from "../core/sessionBiometricFallback";
import { t } from "../i18n";
import {
  appLocked,
  appTheme,
  unlockAppWithBiometrics,
  unlockAppWithPasscode,
  unlockAppWithLegacyPasscodes,
  wallets,
} from "../state/wallet";
import { LegacyPassphraseFields, createLegacyPassphraseFields } from "./AppPassphraseFields";
import { FRESNICA_ACTIONS_MARK_URI } from "./brandAssets";
import { BottomSheet, FieldInput, FresnicaButton } from "./components";

export function createSessionUnlockInteraction(onUnlocked: () => void) {
  const passwordVisible = signal(false);
  const passphrase = signal("");
  const failed = signal(false);
  const legacyMode = signal(false);
  const legacy = createLegacyPassphraseFields();
  const protectedWallets = () => wallets().filter(w => w.protected);
  const busy = signal(false);
  let automaticClaimed = false;
  let epoch = 0;
  let inFlight = false;

  const closePassphrase = () => {
    passwordVisible.set(false);
    passphrase.set("");
    failed.set(false);
    legacyMode.set(false);
    legacy.reset();
  };

  async function requestUnlock() {
    if (!appLocked() || lifecycle() !== "active" || inFlight || passwordVisible()) return;
    automaticClaimed = true;
    const ticket = epoch;
    const stillCurrent = () => epoch === ticket && appLocked() && lifecycle() !== "background";
    inFlight = true;
    busy.set(true);
    try {
      const result = await unlockAppWithBiometrics(stillCurrent);
      if (result === "unlocked") onUnlocked();
      else if (result === "unavailable" && stillCurrent()) passwordVisible.set(true);
      // Native cancellation or an unclassified false result leaves the lock screen.
    } catch (error) {
      if (stillCurrent() && shouldOfferWalletPassphrase(error)) passwordVisible.set(true);
    } finally {
      inFlight = false;
      busy.set(false);
    }
  }

  effect(() => {
    const locked = appLocked();
    const state = lifecycle();
    if (!locked || state === "background") {
      if (!locked) automaticClaimed = false;
      epoch += 1;
      const ticket = epoch;
      queueMicrotask(() => {
        if (epoch === ticket) closePassphrase();
      });
      return;
    }
    if (state !== "active" || automaticClaimed) return;
    automaticClaimed = true;
    const ticket = epoch;
    queueMicrotask(() => {
      if (epoch === ticket) void requestUnlock();
    });
  });

  function confirmPassphrase() {
    if (lifecycle() !== "active" || !appLocked() || !passwordVisible() || inFlight) return;
    const value = passphrase();
    if (legacyMode() ? !legacy.ready(protectedWallets().map(w => w.name)) : !value) return;
    passphrase.set("");
    const ok = legacyMode()
      ? unlockAppWithLegacyPasscodes(legacy.entries(protectedWallets().map(w => w.name)))
      : unlockAppWithPasscode(value);
    legacy.reset();
    if (ok) {
      closePassphrase();
      onUnlocked();
    } else {
      failed.set(true);
    }
  }

  return { passwordVisible, passphrase, failed, busy, requestUnlock, confirmPassphrase, closePassphrase, legacyMode, legacy, protectedWallets };
}

export function SessionUnlockScreen(props: {
  interaction: ReturnType<typeof createSessionUnlockInteraction>;
}) {
  const unlock = props.interaction;
  return (
    <View style={{
      flex: 1,
      backgroundColor: appTheme().colors.background,
      paddingTop: "env(safe-area-inset-top)",
      paddingRight: "env(safe-area-inset-right)",
      paddingBottom: "env(safe-area-inset-bottom)",
      paddingLeft: "env(safe-area-inset-left)",
    }}>
      <Scroll style={{ flex: 1 }}>
        <View style={{ alignItems: "center", gap: 12, padding: 24, paddingTop: 80 }}>
          <Image src={FRESNICA_ACTIONS_MARK_URI} style={{ width: 86, height: 86 }} />
          <Text style={{ ...appTheme().typography.title, color: appTheme().colors.textPrimary }}>
            {t("app.lockedMark")}
          </Text>
          <Text style={{ ...appTheme().typography.body, color: appTheme().colors.textSecondary, textAlign: "center" }}>
            {t("app.lockSubtitle")}
          </Text>
        </View>
      </Scroll>
      <If when={!unlock.passwordVisible()}>
        <View style={{ paddingHorizontal: 24, paddingBottom: 32 }}>
          <FresnicaButton
            label={t(unlock.busy() ? "app.unlocking" : "app.unlock")}
            disabled={unlock.busy()}
            onPress={() => { void unlock.requestUnlock(); }}
          />
        </View>
      </If>
      <BottomSheet
        open={unlock.passwordVisible()}
        sensitive={true}
        title={t("app.unlockPasscodeLabel")}
        onClose={unlock.closePassphrase}
      >
        <View style={{ gap: 14 }}>
          <If when={!unlock.legacyMode()}>
          <FieldInput
            label={t("app.unlockPasscodeLabel")}
            placeholder={t("app.unlockPasscodePlaceholder")}
            value={unlock.passphrase()}
            masked={true}
            onChange={(value) => unlock.passphrase.set(value)}
          />
          </If>
          <If when={unlock.legacyMode()}>
            <LegacyPassphraseFields fields={unlock.legacy} wallets={unlock.protectedWallets()} />
          </If>
          <If when={unlock.failed()}>
            <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.negative }}>
              {t("app.incorrectPasscode")}
            </Text>
          </If>
          <If when={unlock.protectedWallets().length > 1}>
            <FresnicaButton label={t(unlock.legacyMode() ? "common.cancel" : "security.unlockLegacyPassphrases")}
              variant="secondary" onPress={() => {
                unlock.passphrase.set(""); unlock.legacy.reset(); unlock.failed.set(false);
                unlock.legacyMode.set(!unlock.legacyMode());
              }} />
          </If>
          <FresnicaButton
            label={t("app.unlock")}
            disabled={unlock.legacyMode() ? !unlock.legacy.ready(unlock.protectedWallets().map(w => w.name)) : !unlock.passphrase()}
            onPress={unlock.confirmPassphrase}
          />
        </View>
      </BottomSheet>
    </View>
  );
}
