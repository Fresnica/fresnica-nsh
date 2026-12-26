// Minimal NSH adaptation of ref-mobile src/features/accounts/WatchOnlyConversionAction.tsx
// Host differences only: nsh signal/effect/cleanup + refHostAdapter/refAccountHostPrimitives imports.
import { cleanup, effect, signal } from "nsh";

import type { WatchOnlyConversion } from "../../capabilities/account/watchOnlyConversion";
import {
  NativeButton,
  PassphrasePrompt,
  Pressable,
  RefBottomSheet,
  ScrollView,
  RefText as Text,
} from "../../../../ui/refAccountHostPrimitives";
import {
  AppState,
  createReviewAuthorization,
  useLocalization,
  useThemedStyles,
  type PassphraseInputHandle,
  type RefHolder,
} from "../../../../ui/refHostAdapter";
import type { FresnicaAppTheme } from "../../../../ui/theme";

export type WatchOnlyConversionActionProps = Readonly<{
  active: boolean;
  prepare(): WatchOnlyConversion;
  onConverted(): void;
}>;

export function WatchOnlyConversionAction(props: WatchOnlyConversionActionProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const inputRef: RefHolder<PassphraseInputHandle> = { current: null };
  let operation: WatchOnlyConversion | undefined;
  let request: AbortController | undefined;
  const present = signal(false);
  const confirmed = signal(false);
  const busy = signal(false);
  const error = signal<string | undefined>(undefined);
  const { ticket, open, clear, owns } = createReviewAuthorization(inputRef, (v) => present.set(v));

  const retire = (reset = true) => {
    request?.abort();
    request = undefined;
    operation = undefined;
    if (!reset) {
      inputRef.current?.clear();
      return;
    }
    clear();
    confirmed.set(false);
    busy.set(false);
    error.set(undefined);
  };

  effect(() => {
    if (!props.active) retire();
  });

  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") retire();
  });
  cleanup(() => {
    subscription.remove();
    retire(false);
  });

  const isForeground = () =>
    props.active && (AppState.currentState == null || AppState.currentState === "active");

  const begin = () => {
    if (!isForeground() || operation) return;
    error.set(undefined);
    try {
      operation = props.prepare();
      open();
    } catch {
      error.set("accounts.convert.error");
    }
  };

  const submit = async () => {
    if (!isForeground() || !owns(ticket()) || !confirmed() || request || !operation) return;
    const passphrase = inputRef.current?.consume();
    if (!passphrase) return;
    const owner = new AbortController();
    request = owner;
    busy.set(true);
    error.set(undefined);
    try {
      await operation({ passphrase, backupAcknowledged: confirmed(), signal: owner.signal });
      if (!owner.signal.aborted && request === owner && isForeground()) {
        retire();
        props.onConverted();
      }
    } catch (failure) {
      if (!owner.signal.aborted && request === owner && isForeground()) {
        const code =
          typeof failure === "object" && failure && "code" in failure
            ? (failure as { code?: unknown }).code
            : undefined;
        const message = failure instanceof Error ? failure.message : undefined;
        error.set(
          code === "invalid-passcode" || message === "invalid-passcode"
            ? "accounts.convert.invalidPassphrase"
            : message === "watch-only-conversion-pending"
              ? "accounts.convert.pending"
              : "accounts.convert.error",
        );
      }
    } finally {
      if (request === owner) {
        request = undefined;
        busy.set(false);
      }
    }
  };

  const dismiss = () => retire();

  return (
    <>
      <NativeButton
        appearance="interface-flow"
        label={t("accounts.convert.title")}
        variant="danger-outline"
        onPress={begin}
      />
      <If when={!ticket() && error()}>
        <Text role="alert" style={styles.error}>
          {t(error()!)}
        </Text>
      </If>
      <RefBottomSheet
        variant="content"
        title={t("accounts.convert.title")}
        visible={ticket() !== undefined && props.active}
        closeDisabled={busy()}
        onClose={dismiss}
        avoidAndroidKeyboard
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.body}>{t("accounts.convert.description")}</Text>
          <Text style={styles.body}>{t("accounts.convert.lastSignerNotice")}</Text>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: confirmed(), disabled: busy() }}
            disabled={busy()}
            onPress={() => confirmed.set(!confirmed())}
            style={styles.backupCheck}
          >
            <Text style={styles.body}>
              {(confirmed() ? "☑ " : "☐ ") + t("accounts.convert.backup")}
            </Text>
          </Pressable>
          <PassphrasePrompt
            embedded
            active={props.active}
            visible={ticket() !== undefined}
            busy={busy()}
            destructive
            confirmLabel={t("accounts.convert.title")}
            inputRef={inputRef}
            hasValue={confirmed() && present()}
            onPresenceChange={(v) => present.set(v)}
            onConfirm={submit}
            onCancel={dismiss}
            onExpire={dismiss}
            error={error() ? t(error()!) : undefined}
          />
        </ScrollView>
      </RefBottomSheet>
    </>
  );
}

function createStyles(theme: FresnicaAppTheme) {
  return {
    content: { padding: theme.spacing.md, gap: theme.spacing.sm },
    body: { ...theme.typography.body, color: theme.colors.textSecondary },
    error: { ...theme.typography.caption, color: theme.colors.negative },
    backupCheck: { minHeight: 44, paddingVertical: theme.spacing.sm },
  };
}
