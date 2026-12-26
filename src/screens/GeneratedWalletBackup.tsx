import { Text, View, signal } from "nsh";
import { t } from "../i18n";
import {
  beginMnemonicBackupVerification,
  evaluateMnemonicBackupVerification,
  type MnemonicBackupVerificationState,
} from "../core/ref/mnemonicBackupVerificationState";
import {
  appTheme,
  commitGeneratedMnemonicDraftAsync,
  generatedMnemonicDraftSession,
  NEW_MNEMONIC_LANGUAGES,
  NEW_MNEMONIC_WORD_COUNTS,
  newWalletDraft,
  refreshGeneratedMnemonicDraftAsync,
  saveGeneratedWallet,
  type NewMnemonicLanguage,
  type NewMnemonicWordCount,
} from "../state/wallet";
import { BottomSheet, FieldInput, FresnicaButton, SegmentedControl } from "../ui/components";

/** Exact phrase words only; compact two columns, no fixed-height blank panel. */
export function MnemonicWordGrid(props: { phrase: string }) {
  const words = () => props.phrase.trim().split(/\s+/u).filter(Boolean);
  return (
    <If when={words().length > 0}>
      <View style={{ flexDirection: "row", gap: 10, padding: 10, borderRadius: 14, borderWidth: 1, borderColor: appTheme().colors.border }}>
        <Each of={[0, 1]} key={(col) => col}>
          {(col) => (
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Each
                of={words()
                  .slice(col() * Math.ceil(words().length / 2), (col() + 1) * Math.ceil(words().length / 2))
                  .map((word, i) => ({ word, index: col() * Math.ceil(words().length / 2) + i + 1 }))}
                key={(row) => row.index}
              >
                {(row) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={{ width: 24, fontSize: 11, color: appTheme().colors.textTertiary, textAlign: "right" }}>
                      {row().index}.
                    </Text>
                    <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textPrimary, flexShrink: 1 }}>
                      {row().word}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

function languageLabel(lang: NewMnemonicLanguage): string {
  if (lang === "chinese_simplified") return "简体中文";
  if (lang === "chinese_traditional") return "繁體中文";
  return "English";
}

export function GeneratedWalletBackup(props: {
  draftId?: string;
  sessionId?: string;
  onSaved: () => void;
}) {
  const verification = signal<MnemonicBackupVerificationState>({ kind: "phrase" });
  const answers = signal<readonly string[]>([]);
  const mismatch = signal(false);
  const saveError = signal(false);
  const busy = signal(false);

  const initialSession = props.sessionId ? generatedMnemonicDraftSession() : null;
  const selectedLang = signal<NewMnemonicLanguage>(initialSession?.initialLanguage ?? "english");
  const selectedCount = signal<NewMnemonicWordCount>(initialSession?.initialCount ?? "24");

  const refreshOpen = signal(false);
  const refreshPassphrase = signal("");
  const refreshFailed = signal(false);
  const refreshing = signal(false);

  const session = () => {
    if (!props.sessionId) return null;
    const cur = generatedMnemonicDraftSession();
    return cur?.sessionId === props.sessionId ? cur : null;
  };
  const legacyDraft = () => {
    if (!props.draftId) return null;
    const cur = newWalletDraft();
    return cur?.draftId === props.draftId ? cur : null;
  };

  const activePhrase = (): string => {
    const s = session();
    if (s) return s.drafts[selectedLang()][selectedCount()].mnemonic;
    return legacyDraft()?.phrase ?? "";
  };
  const activeWordCount = (): 12 | 24 => {
    if (session()) return selectedCount() === "12" ? 12 : 24;
    return (legacyDraft()?.wordCount ?? 24) as 12 | 24;
  };

  const positions = () => {
    const state = verification();
    return state.kind === "challenge" ? state.positions : [];
  };

  const beginVerification = () => {
    if (!activePhrase()) return;
    answers.set([]);
    mismatch.set(false);
    saveError.set(false);
    verification.set(beginMnemonicBackupVerification(activeWordCount()));
  };

  const save = async (later: boolean) => {
    if (busy()) return;
    const state = verification();
    const phrase = activePhrase();
    if (!phrase || (later ? state.kind !== "phrase" : state.kind !== "challenge")) return;
    if (!later && !evaluateMnemonicBackupVerification(phrase, state, answers()).verified) {
      mismatch.set(true);
      return;
    }
    busy.set(true);
    saveError.set(false);
    try {
      const s = session();
      if (s) {
        const proof =
          !later && state.kind === "challenge"
            ? state.positions.map((pos, idx) => [pos, answers()[idx] ?? ""] as const)
            : null;
        const ok = await commitGeneratedMnemonicDraftAsync(
          s.sessionId,
          selectedLang(),
          selectedCount(),
          later ? "deferred" : "confirmed",
          proof,
        );
        if (ok) {
          answers.set([]);
          props.onSaved();
        } else {
          saveError.set(true);
        }
        return;
      }
      const d = legacyDraft();
      if (d && saveGeneratedWallet(d.draftId, later ? null : { state, answers: answers() })) {
        answers.set([]);
        props.onSaved();
      } else {
        saveError.set(true);
      }
    } finally {
      busy.set(false);
    }
  };

  const doRefresh = async () => {
    const s = session();
    const pass = refreshPassphrase();
    if (!s || !pass || refreshing()) return;
    refreshing.set(true);
    refreshFailed.set(false);
    try {
      const ok = await refreshGeneratedMnemonicDraftAsync(
        s.sessionId,
        selectedLang(),
        selectedCount(),
        pass,
      );
      if (ok) {
        refreshPassphrase.set("");
        refreshOpen.set(false);
      } else {
        refreshFailed.set(true);
      }
    } finally {
      refreshing.set(false);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <If
        when={verification().kind === "phrase"}
        else={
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
            <FresnicaButton label={t("home.confirmBackup")} disabled={busy()} onPress={() => { void save(false); }} />
            <FresnicaButton
              label={t("common.back")}
              variant="secondary"
              disabled={busy()}
              onPress={() => {
                answers.set([]);
                saveError.set(false);
                verification.set({ kind: "phrase" });
              }}
            />
          </View>
        }
      >
        <Text style={{ color: appTheme().colors.textSecondary }}>{t("accounts.add.backup.body")}</Text>
        <If when={session() !== null}>
          <View style={{ gap: 8 }}>
            <SegmentedControl<NewMnemonicLanguage>
              accessibilityLabel={t("accounts.add.create.recoveryPhraseLanguage")}
              options={NEW_MNEMONIC_LANGUAGES.map((lang) => ({ id: lang, label: languageLabel(lang) }))}
              selected={selectedLang()}
              onSelect={(lang) => {
                if (!busy()) {
                  selectedLang.set(lang);
                  refreshFailed.set(false);
                }
              }}
            />
            <SegmentedControl<NewMnemonicWordCount>
              accessibilityLabel={t("accounts.add.create.recoveryPhraseLength")}
              options={NEW_MNEMONIC_WORD_COUNTS.map((count) => ({
                id: count,
                label: count === "12" ? t("accounts.add.create.words12") : t("accounts.add.create.words24"),
              }))}
              selected={selectedCount()}
              onSelect={(count) => {
                if (!busy()) {
                  selectedCount.set(count);
                  refreshFailed.set(false);
                }
              }}
            />
          </View>
        </If>
        <MnemonicWordGrid phrase={activePhrase()} />
        <Text style={{ color: appTheme().colors.textSecondary }}>{t("accounts.backup.useWarning")}</Text>
        <If when={session() !== null}>
          <FresnicaButton
            label={t("accounts.backup.refresh")}
            variant="ghost"
            icon="refreshCw"
            disabled={busy() || refreshing()}
            onPress={() => {
              refreshPassphrase.set("");
              refreshFailed.set(false);
              refreshOpen.set(true);
            }}
          />
        </If>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}>
            <FresnicaButton label={t("accounts.backup.later")} variant="secondary" disabled={busy()} onPress={() => { void save(true); }} />
          </View>
          <View style={{ flex: 1 }}>
            <FresnicaButton label={t("home.backupNow")} disabled={busy()} onPress={beginVerification} />
          </View>
        </View>
      </If>
      <If when={saveError()}>
        <Text style={{ color: appTheme().colors.negative }}>{t("onboarding.generatedWalletSaveFailed")}</Text>
      </If>

      <BottomSheet
        sensitive={true}
        open={refreshOpen()}
        title={t("accounts.backup.refresh")}
        onClose={() => {
          if (refreshing()) return;
          refreshPassphrase.set("");
          refreshFailed.set(false);
          refreshOpen.set(false);
        }}
      >
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, color: appTheme().colors.textSecondary }}>
            {t("accounts.backup.refreshDescription")}
          </Text>
          <FieldInput
            label={t("common.passcode")}
            placeholder="••••••"
            value={refreshPassphrase()}
            masked={true}
            disabled={refreshing()}
            onChange={(v) => {
              refreshPassphrase.set(v);
              refreshFailed.set(false);
            }}
          />
          <If when={refreshFailed()}>
            <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>
              {t("accounts.backup.refreshFailed")}
            </Text>
          </If>
          <FresnicaButton
            label={t("common.confirm")}
            disabled={refreshing() || !refreshPassphrase()}
            onPress={() => { void doRefresh(); }}
          />
          <FresnicaButton
            label={t("common.cancel")}
            variant="secondary"
            disabled={refreshing()}
            onPress={() => {
              refreshPassphrase.set("");
              refreshFailed.set(false);
              refreshOpen.set(false);
            }}
          />
        </View>
      </BottomSheet>
    </View>
  );
}
