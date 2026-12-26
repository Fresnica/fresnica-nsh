import { Text, View, cleanup, effect, lifecycle, signal } from "nsh";
import { t } from "../../i18n";
import {
  appTheme,
  network,
  prepareConvertAccountToWatchOnly,
  protectionErrorText,
} from "../../state/wallet";
import { AppSwitchRow, BottomSheet, FieldInput, FresnicaButton } from "../../ui/components";
import type { WalletSummary } from "../../types";

export type WatchOnlyConversionActionProps = Readonly<{
  wallet: WalletSummary;
  onConverted?: () => void;
}>;

export function WatchOnlyConversionAction(props: WatchOnlyConversionActionProps) {
  const open = signal(false);
  const backupAck = signal(false);
  const passcode = signal("");
  const busy = signal(false);
  const error = signal<string | null>(null);
  let activeController: AbortController | null = null;
  let prepared: ReturnType<typeof prepareConvertAccountToWatchOnly> | null = null;
  let initialNetwork = network();
  let initialWalletKey = `${props.wallet.network}:${props.wallet.name}:${props.wallet.address}`;

  const retire = (preserveError = false) => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    prepared = null;
    open.set(false);
    backupAck.set(false);
    passcode.set("");
    busy.set(false);
    if (!preserveError) error.set(null);
  };

  cleanup(() => retire());

  effect(() => {
    if (lifecycle() === "background" && open()) {
      retire();
    }
  });

  effect(() => {
    const curNet = network();
    const curKey = `${props.wallet.network}:${props.wallet.name}:${props.wallet.address}`;
    if (open() && (curNet !== initialNetwork || curKey !== initialWalletKey)) {
      retire();
    }
  });

  const begin = () => {
    error.set(null);
    try {
      // Bind exact account, slotId, scopeEpoch, and authGeneration BEFORE displaying confirmation sheet.
      prepared = prepareConvertAccountToWatchOnly(props.wallet);
    } catch (err) {
      error.set(protectionErrorText(err));
      return;
    }
    initialNetwork = network();
    initialWalletKey = `${props.wallet.network}:${props.wallet.name}:${props.wallet.address}`;
    backupAck.set(false);
    passcode.set("");
    open.set(true);
  };

  const confirm = async () => {
    if (busy() || !backupAck() || !passcode() || !prepared) return;
    const handle = prepared;
    error.set(null);
    busy.set(true);
    const controller = new AbortController();
    activeController = controller;
    try {
      await handle.execute({
        passcode: passcode(),
        backupAcknowledged: backupAck(),
        signal: controller.signal,
      });
      if (!controller.signal.aborted && activeController === controller) {
        retire();
        props.onConverted?.();
      }
    } catch (err) {
      if (!controller.signal.aborted && activeController === controller) {
        const msg = String(err);
        error.set(
          msg.includes("watch-only-conversion-pending")
            ? t("accounts.convert.pending")
            : msg.includes("invalid")
              ? t("accounts.convert.invalidPassphrase")
              : protectionErrorText(err),
        );
      }
    } finally {
      if (activeController === controller) {
        activeController = null;
        busy.set(false);
      }
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <FresnicaButton
        label={t("account.convertWatchOnly")}
        variant="secondary"
        onPress={begin}
      />
      <If when={!open() && error()}>
        {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
      </If>
      <BottomSheet
        sensitive={true}
        open={open()}
        title={t("account.convertWatchOnly")}
        onClose={() => {
          if (busy()) return;
          retire();
        }}
      >
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 12, lineHeight: 18, color: appTheme().colors.textSecondary }}>
            {t("accounts.convert.description")}
          </Text>
          <AppSwitchRow
            title={t("accounts.convert.backup")}
            checked={backupAck()}
            disabled={busy()}
            last={true}
            onChange={(checked) => backupAck.set(checked)}
          />
          <FieldInput
            label={t("common.passcode")}
            placeholder="••••••"
            value={passcode()}
            masked={true}
            disabled={busy()}
            onChange={(v) => passcode.set(v)}
          />
          <If when={error()}>
            {(m) => <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{m()}</Text>}
          </If>
          <FresnicaButton
            label={t("account.convertWatchOnly")}
            variant="danger"
            disabled={busy() || !backupAck() || !passcode()}
            onPress={() => { void confirm(); }}
          />
        </View>
      </BottomSheet>
    </View>
  );
}
