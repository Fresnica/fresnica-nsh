// NSH adapter for ref-mobile NewPassphraseGuidance and PassphraseInput.
import { Text, View, signal } from "nsh";
import { createStyles } from "../core/ref/features/security/NewPassphraseGuidance/styles";
import { assessNewProtectionPassphrase } from "../core/ref/newPassphrasePolicy";
import { appTheme } from "../state/wallet";
import { t } from "../i18n";
import { AppSwitchRow, FieldInput } from "./components";

export function createAppPassphraseFields() {
  const value = signal("");
  const confirmation = signal("");
  const shortRiskAccepted = signal(false);
  const reset = () => { value.set(""); confirmation.set(""); shortRiskAccepted.set(false); };
  const setValue = (next: string) => { value.set(next); shortRiskAccepted.set(false); };
  const ready = (existing: boolean) => {
    if (existing) return value().length > 0;
    const assessment = assessNewProtectionPassphrase(value());
    return !assessment.rejection && (assessment.meetsMinimum || shortRiskAccepted()) &&
      value() === confirmation();
  };
  return { value, confirmation, shortRiskAccepted, reset, setValue, ready };
}
export function resolvePassphraseGuidanceStyles(theme = appTheme()) {
  return createStyles(theme);
}

export function AppPassphraseFields(props: {
  fields: ReturnType<typeof createAppPassphraseFields>;
  existing: boolean;
  disabled?: boolean;
  /** Existing-only fields are used for an existing signer; new protection is always confirmed. */
}) {
  const f = props.fields;
  const styles = () => resolvePassphraseGuidanceStyles(appTheme());
  const assessment = () => assessNewProtectionPassphrase(f.value());
  return (
    <View style={styles().content}>
      <FieldInput
        label={t(props.existing ? "accounts.add.currentPassphrase" : "accounts.add.newPassphrase")}
        placeholder={t(props.existing ? "accounts.add.currentPassphrasePlaceholder" : "accounts.add.newPassphrasePlaceholder")}
        value={f.value()} masked={true} disabled={props.disabled} onChange={f.setValue}
      />
      <If when={!props.existing}>
        <FieldInput label={t("accounts.add.confirmPassphrase")} placeholder={t("accounts.add.confirmPassphrasePlaceholder")}
          value={f.confirmation()} masked={true} disabled={props.disabled} onChange={(v) => f.confirmation.set(v)} />
        <Text style={{ ...styles().body, fontSize: 12, lineHeight: 18, color: appTheme().colors.textSecondary }}>
          {t("passphrase.policy.recommendation")}
        </Text>
        <If when={f.value() && assessment().rejection === "numeric-only"}>
          <Text style={styles().error}>{t("passphrase.policy.numeric-only")}</Text>
        </If>
        <If when={f.value() && assessment().rejection === "predictable"}>
          <Text style={styles().error}>{t("passphrase.policy.predictable")}</Text>
        </If>
        <If when={f.value() && !assessment().rejection && !assessment().meetsMinimum}>
          <AppSwitchRow title={t("passphrase.policy.acceptRisk")} subtitle={t("passphrase.policy.shortRisk")}
            checked={f.shortRiskAccepted()} disabled={props.disabled} onChange={(v) => f.shortRiskAccepted.set(v)} />
        </If>
        <If when={f.confirmation() && f.confirmation() !== f.value()}>
          <Text style={styles().error}>{t("accounts.add.import.passphraseMismatch")}</Text>
        </If>
      </If>
    </View>
  );
}

/** Explicit, full-coverage verification for legacy installations only. */
export function createLegacyPassphraseFields() {
  const values = signal<Record<string, string>>({});
  return {
    values,
    reset: () => values.set({}),
    ready: (walletNames: readonly string[]) => walletNames.length > 0 && walletNames.every(name => !!values()[name]),
    entries: (walletNames: readonly string[]) => walletNames.map(name => [name, values()[name] ?? ""] as const),
  };
}
export function LegacyPassphraseFields(props: {
  fields: ReturnType<typeof createLegacyPassphraseFields>;
  wallets: readonly { name: string; label?: string | null }[];
  disabled?: boolean;
}) {
  return <View style={{ gap: 12 }}>
    <Text style={{ fontSize: 12, color: appTheme().colors.textSecondary }}>{t("security.legacyPassphrasesNotice")}</Text>
    <Each of={props.wallets} key={w => w.name}>{w => <FieldInput
      label={w().label || w().name} placeholder={t("accounts.add.currentPassphrasePlaceholder")}
      masked={true} disabled={props.disabled} value={props.fields.values()[w().name] ?? ""}
      onChange={v => props.fields.values.set({...props.fields.values(), [w().name]: v})}
    />}</Each>
  </View>;
}
