import { Text, View, cleanup, effect, lifecycle, signal } from "nsh";
import { beginMnemonicBackupVerification, evaluateMnemonicBackupVerification } from "../core/ref/mnemonicBackupVerificationState";
import type { MnemonicBackupVerificationState } from "../core/ref/mnemonicBackupVerificationState";
import { t } from "../i18n";
import { appLocked, appTheme, backupScreenEpoch, finishVerifiedBackup, getBridge, network, wallets, walletDisplayName } from "../state/wallet";
import { MnemonicWordGrid } from "./GeneratedWalletBackup";
import type { RevealedBackup } from "../types";
import { AccountIdentityCard, BottomSheet, FieldInput, FresnicaButton } from "../ui/components";

/** Ephemeral, reauthenticated recovery for a saved account. Never selects an account or puts secret material in navigation. */
export function ResumeBackupSheet(props: { name: string; address: string; onClose: () => void }) {
  const target = { name: props.name, address: props.address, network: network(), epoch: backupScreenEpoch() };
  const passcode = signal("");
  const phrase = signal("");
  const challenge = signal<MnemonicBackupVerificationState | null>(null);
  const answers = signal<string[]>([]);
  const error = signal<string | null>(null);
  const valid = () => lifecycle()==="active" && !appLocked() && target.epoch === backupScreenEpoch() && network() === target.network &&
    wallets().some(w => w.name === target.name && w.address === target.address);

  const clear = () => {passcode.set("");phrase.set("");challenge.set(null);answers.set([]);error.set(null);};
  const close = () => { clear();props.onClose(); };
  cleanup(clear);
  effect(() => { if (!valid()) queueMicrotask(()=>{if(!valid())close();}); });
  const unlock = () => {
    if (!valid()) { close(); return; }
    error.set(null);
    try {
      const saved = JSON.parse(getBridge().revealWalletBackup(target.network, target.name, passcode())) as RevealedBackup;
      if (saved.kind !== "mnemonic" || !saved.mnemonic?.trim()) { error.set(t("accounts.backup.unverified")); return; }
      passcode.set(""); phrase.set(saved.mnemonic);
    } catch { error.set(t("passphrase.prompt.incorrect")); }
  };
  const start = () => {
    if (!valid()) { close(); return; }
    answers.set([]); error.set(null);
    challenge.set(beginMnemonicBackupVerification(phrase().trim().split(/\s+/u).length));
  };
  const verify = () => {
    if (!valid()) { close(); return; }
    const state = challenge();
    if (!state || !evaluateMnemonicBackupVerification(phrase(), state, answers()).verified) {
      error.set(t("backup.verify.mismatch")); return;
    }
    try { finishVerifiedBackup(target.name, target.address); }
    catch { error.set(t("accounts.backup.unverified")); return; }
    close();
  };
  const positions = () => { const s = challenge(); return s?.kind === "challenge" ? s.positions : []; };
  return (
    <BottomSheet sensitive={true} open={true} title={t("account.completeBackup")} onClose={close}>
      <View style={{ gap: 12 }}>
        <If when={!phrase()}>
          <View style={{ gap: 12 }}>
            <FieldInput label={t("common.passcode")} placeholder="••••••" value={passcode()} masked={true} onChange={v => passcode.set(v)} />
            <FresnicaButton label={t("common.confirm")} onPress={unlock} />
          </View>
        </If>
        <If when={!!phrase() && !challenge()}>
          <View style={{ gap: 12 }}>
            <AccountIdentityCard presentation="field" address={target.address}
              name={walletDisplayName(wallets().find(w=>w.name===target.name&&w.address===target.address))}/>
            <Text style={{ color: appTheme().colors.textSecondary }}>{t("backup.verify.presentationHint")}</Text>
            <MnemonicWordGrid phrase={phrase()}/>
            <FresnicaButton label={t("backup.verify.start")} onPress={start} />
          </View>
        </If>
        <If when={!!challenge()}>
          <View style={{ gap: 12 }}>
            <Text style={{ color: appTheme().colors.textSecondary }}>{t("backup.verify.body")}</Text>
            <Each of={positions()} key={pos => String(pos)}>
              {(pos) => (
                <FieldInput label={t("backup.verify.wordLabel", { position: pos() + 1 })}
                  placeholder={t("backup.verify.wordPlaceholder")}
                  value={answers()[positions().indexOf(pos())] ?? ""}
                  onChange={v => {
                    const next = [...answers()]; next[positions().indexOf(pos())] = v; answers.set(next);
                  }} />
              )}
            </Each>
            <FresnicaButton label={t("backup.verify.submit")} onPress={verify} />
            <FresnicaButton label={t("backup.verify.showPhrase")} variant="secondary" onPress={() => {
              answers.set([]); error.set(null); challenge.set(null);
            }} />
          </View>
        </If>
        <If when={error()}>{(msg) => <Text style={{ color: appTheme().colors.negative }}>{msg()}</Text>}</If>
      </View>
    </BottomSheet>
  );
}
