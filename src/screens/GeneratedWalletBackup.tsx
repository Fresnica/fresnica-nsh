import { Text, View, signal } from "nsh";
import { t } from "../i18n";
import {
  beginMnemonicBackupVerification,
  evaluateMnemonicBackupVerification,
  type MnemonicBackupVerificationState,
} from "../core/ref/mnemonicBackupVerificationState";
import { appTheme, newWalletDraft, saveGeneratedWallet } from "../state/wallet";
import { FieldInput, FresnicaButton } from "../ui/components";

export function GeneratedWalletBackup(props: { draftId: string; onSaved: () => void }) {
  const verification = signal<MnemonicBackupVerificationState>({ kind: "phrase" });
  const answers = signal<readonly string[]>([]);
  const mismatch = signal(false);
  const saveError = signal(false);
  const draft = () => {
    const current = newWalletDraft();
    return current?.draftId === props.draftId ? current : null;
  };
  const words = () => draft()?.phrase.trim().split(/\s+/u) ?? [];
  const positions = () => {
    const state = verification();
    return state.kind === "challenge" ? state.positions : [];
  };
  const beginVerification = () => {
    const current = draft();
    if (!current) return;
    answers.set([]);
    mismatch.set(false);
    saveError.set(false);
    verification.set(beginMnemonicBackupVerification(current.wordCount));
  };
  const save = (later: boolean) => {
    const current = draft();
    const state = verification();
    if (!current || (later ? state.kind !== "phrase" : state.kind !== "challenge")) return;
    if (!later && !evaluateMnemonicBackupVerification(current.phrase, state, answers()).verified) {
      mismatch.set(true);
      return;
    }
    if (saveGeneratedWallet(current.draftId, later ? null : { state, answers: answers() })) {
      answers.set([]);
      props.onSaved();
    } else {
      saveError.set(true);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <If when={verification().kind === "phrase"} else={
        <View style={{ gap: 10 }}>
          <Text style={{ color: appTheme().colors.textSecondary }}>{t("home.backupVerifyDesc")}</Text>
          <Each of={positions()} key={(position) => position}>
            {(position, index) => (
              <FieldInput
                label={t("onboarding.verifyWordPosition", { position: position() + 1 })}
                placeholder={t("home.enterWord")}
                value={answers()[index()] ?? ""}
                onChange={(value) => {
                  const next = [...answers()];
                  next[index()] = value;
                  answers.set(next);
                  mismatch.set(false);
                }}
              />
            )}
          </Each>
          <If when={mismatch()}>
            <Text style={{ color: appTheme().colors.negative }}>{t("home.backupWordsMismatch")}</Text>
          </If>
          <FresnicaButton label={t("home.confirmBackup")} onPress={() => save(false)} />
          <FresnicaButton label={t("common.back")} variant="secondary" onPress={() => {
            answers.set([]);
            saveError.set(false);
            verification.set({ kind: "phrase" });
          }} />
        </View>
      }>
        <Text style={{ color: appTheme().colors.textSecondary }}>{t("accounts.add.backup.body")}</Text>
        <View style={{ flexDirection: "row", gap: 8, padding: 12, borderRadius: 14, backgroundColor: appTheme().colors.surfaceMuted }}>
          <Each of={[0, 1]} key={(col) => col}>
            {(col) => (
              <View style={{ flex: 1, gap: 6 }}>
                <Each
                  of={words().slice(col() * words().length / 2, (col() + 1) * words().length / 2).map(
                    (word, i) => ({ word, index: col() * words().length / 2 + i + 1 }),
                  )}
                  key={(row) => row.index}
                >
                  {(row) => (
                    <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                      <Text style={{ width: 22, fontSize: 11, color: appTheme().colors.textTertiary }}>{row().index}.</Text>
                      <Text style={{ fontSize: 13, fontWeight: "700", color: appTheme().colors.textPrimary }}>{row().word}</Text>
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
        <Text style={{ color: appTheme().colors.textSecondary }}>{t("accounts.backup.useWarning")}</Text>
        <FresnicaButton label={t("home.backupNow")} onPress={beginVerification} />
        <FresnicaButton label={t("accounts.backup.later")} variant="secondary" onPress={() => save(true)} />
      </If>
      <If when={saveError()}>
        <Text style={{ color: appTheme().colors.negative }}>{t("onboarding.generatedWalletSaveFailed")}</Text>
      </If>
    </View>
  );
}
