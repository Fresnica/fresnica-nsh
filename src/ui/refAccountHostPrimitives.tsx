// Thin NSH host adapters for upstream ref-mobile UI primitives consumed by the 6 adapted
// Batch 2 account TSX files (`src/core/ref/features/accounts/*.tsx`).
import { Scroll, Text as NshText, View, signal, type TextStyle, type ViewStyle } from "nsh";
import type { JSX } from "nsh/types";
import { Button as BaseButton, Input as BaseInput } from "nsh/base";
import { AppIcon, type AppIconName } from "./icons";
import {
  AccountAvatar,
  BottomSheet as NshBottomSheet,
  FresnicaButton,
  FresnicaCard,
  hapticLight,
} from "./components";
import { appTheme } from "../state/wallet";
import { t } from "../i18n";
import { setFeedbackHandler, type PassphraseInputHandle, type RefHolder } from "./refHostAdapter";

setFeedbackHandler(hapticLight);

type MaybeAsync = () => void | Promise<void>;

type StyleInput = ViewStyle | TextStyle | undefined | false | null | readonly StyleInput[];

function flattenStyle(style: StyleInput): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    const out: Record<string, unknown> = {};
    for (const item of style) {
      Object.assign(out, flattenStyle(item as StyleInput));
    }
    return out;
  }
  return style as Record<string, unknown>;
}


export function RefText(props: {
  children?: unknown;
  numberOfLines?: number;
  selectable?: boolean;
  accessibilityLabel?: string;
  accessibilityLiveRegion?: "none" | "polite" | "assertive";
  role?: "alert";
  style?: StyleInput;
}) {
  const flat = () => flattenStyle(props.style) as TextStyle;
  if (props.selectable) {
    return (
      <View selectable>
        <NshText
          accessibilityLabel={props.accessibilityLabel}
          accessibilityLiveRegion={props.accessibilityLiveRegion}
          role={props.role}
          style={flat()}
        >
          {props.children as string}
        </NshText>
      </View>
    );
  }
  return (
    <NshText
      accessibilityLabel={props.accessibilityLabel}
      accessibilityLiveRegion={props.accessibilityLiveRegion}
      role={props.role}
      style={flat()}
    >
      {props.children as string}
    </NshText>
  );
}
export { RefText as Text };

export function Pressable(props: {
  children?: JSX.Element | JSX.Element[] | null;
  style?: StyleInput | ((state: { pressed: boolean }) => StyleInput);
  onPress?: MaybeAsync;
  disabled?: boolean;
  accessibilityRole?: "button" | "radio" | "checkbox" | "link" | "none" | "alert";
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: {
    disabled?: boolean;
    selected?: boolean;
    checked?: boolean | "mixed";
    expanded?: boolean;
    busy?: boolean;
  };
  accessible?: boolean;
}) {
  const resolveStyle = () => {
    const raw = typeof props.style === "function" ? props.style({ pressed: false }) : props.style;
    return flattenStyle(raw) as ViewStyle;
  };
  const role = () => {
    if (props.accessibilityRole === "radio") return "radio" as const;
    if (props.accessibilityRole === "checkbox") return "checkbox" as const;
    if (props.accessibilityRole === "link") return "link" as const;
    if (props.accessibilityRole === "none") return "none" as const;
    return "button" as const;
  };
  return (
    <BaseButton
      disabled={props.disabled}
      role={role()}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={props.accessibilityState}
      onPress={() => {
        if (!props.disabled) void props.onPress?.();
      }}
      style={resolveStyle()}
    >
      {props.children}
    </BaseButton>
  );
}

export function ScrollView(props: {
  children?: JSX.Element | JSX.Element[] | null;
  style?: StyleInput;
  contentContainerStyle?: StyleInput;
  showsVerticalScrollIndicator?: boolean;
  keyboardShouldPersistTaps?: "always" | "never" | "handled";
}) {
  return (
    <Scroll
      style={flattenStyle(props.style) as ViewStyle}
      contentStyle={flattenStyle(props.contentContainerStyle) as ViewStyle}
    >
      {props.children}
    </Scroll>
  );
}

export function Screen(props: {
  children?: JSX.Element | JSX.Element[] | null;
  scrollable?: boolean;
  contentInset?: "none" | "default";
}) {
  const bg = () => appTheme().colors.background;
  if (props.scrollable) {
    return (
      <Scroll style={{ flex: 1, backgroundColor: bg() }}>
        {props.children}
      </Scroll>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: bg() }}>
      {props.children}
    </View>
  );
}

export function Card(props: {
  children?: JSX.Element | JSX.Element[] | null;
  inset?: boolean;
  style?: StyleInput;
}) {
  return (
    <View
      style={{
        backgroundColor: appTheme().colors.surface,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        overflow: "hidden",
        ...(props.inset === false ? {} : { padding: 14 }),
        ...(flattenStyle(props.style) as ViewStyle),
      }}
    >
      {props.children}
    </View>
  );
}

export type HeaderActionItem = Readonly<{
  id?: string;
  label: string;
  icon: JSX.Element;
  expanded?: boolean;
  onPress: () => void;
}>;

export function CenteredPageHeader(props: {
  compact?: boolean;
  title: string;
  backLabel: string;
  onBack: () => void;
  backDisabled?: boolean;
  actions?: readonly HeaderActionItem[];
}) {
  const theme = () => appTheme();
  return (
    <View
      style={{
        minHeight: props.compact ? 52 : 58,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme().colors.border,
        backgroundColor: theme().colors.background,
      }}
    >
      <BaseButton
        accessibilityLabel={props.backLabel}
        disabled={props.backDisabled}
        onPress={props.onBack}
        style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
      >
        <AppIcon name="chevronLeft" size={22} color={theme().colors.textPrimary} />
      </BaseButton>
      <RefText
        numberOfLines={1}
        style={{
          flex: 1,
          textAlign: "center",
          fontSize: 17,
          fontWeight: "700",
          color: theme().colors.textPrimary,
        }}
      >
        {props.title}
      </RefText>
      <View style={{ minWidth: 40, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
        <Each of={props.actions ?? []} key={(a) => a.id ?? a.label}>
          {(action) => (
            <BaseButton
              accessibilityLabel={action().label}
              accessibilityState={action().expanded !== undefined ? { expanded: action().expanded } : undefined}
              onPress={action().onPress}
              style={{ width: 38, height: 38, alignItems: "center", justifyContent: "center" }}
            >
              {action().icon}
            </BaseButton>
          )}
        </Each>
      </View>
    </View>
  );
}

export type BottomSheetHeaderAction = Readonly<{
  id?: string;
  icon: AppIconName;
  label: string;
  disabled?: boolean;
  selected?: boolean;
  onPress: () => void;
}>;

export function RefBottomSheet(props: {
  visible: boolean;
  title: string;
  onClose: () => void;
  closeDisabled?: boolean;
  closeLabel?: string;
  variant?: "content" | "full";
  animateUserClose?: boolean;
  avoidAndroidKeyboard?: boolean;
  headerActions?: readonly BottomSheetHeaderAction[];
  children?: JSX.Element | JSX.Element[] | null;
}) {
  return (
    <NshBottomSheet
      open={props.visible}
      title={props.title}
      onClose={() => {
        if (!props.closeDisabled) props.onClose();
      }}
      headerTrailing={
        props.headerActions && props.headerActions.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Each of={props.headerActions} key={(a) => a.id ?? a.label}>
              {(a) => (
                <BaseButton
                  accessibilityLabel={a().label}
                  accessibilityState={{ disabled: a().disabled, selected: a().selected }}
                  disabled={a().disabled}
                  onPress={() => {
                    if (!a().disabled) a().onPress();
                  }}
                  style={{ width: 34, height: 34, alignItems: "center", justifyContent: "center" }}
                >
                  <AppIcon
                    name={a().icon}
                    size={18}
                    color={a().selected ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary}
                  />
                </BaseButton>
              )}
            </Each>
          </View>
        ) : undefined
      }
    >
      <View>{props.children}</View>
    </NshBottomSheet>
  );
}

/** Deterministic static avatar with ZERO network fetch (used for pending/unconfirmed accounts). */
export function AccountAvatarImage(props: { seed: string; size?: number }) {
  const size = () => props.size ?? 38;
  const label = () => (props.seed.slice(-2) || "??").toUpperCase();
  return (
    <View
      accessible={false}
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        backgroundColor: appTheme().colors.surfaceMuted,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <RefText style={{ fontSize: Math.max(10, Math.round(size() * 0.32)), fontWeight: "700", color: appTheme().colors.textSecondary }}>
        {label()}
      </RefText>
    </View>
  );
}

export function RefAccountAvatar(props: { address: string; size?: number; active?: boolean }) {
  return <AccountAvatar address={props.address} size={props.size} active={props.active} />;
}

export function RefAccountIdentity(props: {
  address: string;
  avatar?: JSX.Element;
  name: string;
  stacked?: boolean;
  showAddress?: boolean;
  fullAddress?: boolean;
  nameAccessory?: JSX.Element;
  supportingText?: string;
}) {
  const theme = () => appTheme();
  const displayAddr = () =>
    props.fullAddress
      ? props.address
      : props.address.length > 10
        ? `${props.address.slice(0, 4)}...${props.address.slice(-4)}`
        : props.address;
  return (
    <View
      style={{
        flexDirection: props.stacked ? "column" : "row",
        alignItems: "center",
        gap: 10,
        flex: props.stacked ? undefined : 1,
        minWidth: 0,
      }}
    >
      {props.avatar ?? <AccountAvatar address={props.address} size={38} />}
      <View style={{ flex: props.stacked ? undefined : 1, minWidth: 0, alignItems: props.stacked ? "center" : "flex-start", gap: 3 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <RefText numberOfLines={2} style={{ fontSize: 15, fontWeight: "700", color: theme().colors.textPrimary }}>
            {props.name}
          </RefText>
          {props.nameAccessory}
        </View>
        <If when={props.showAddress !== false}>
          <RefText
            numberOfLines={props.fullAddress ? undefined : 1}
            style={{ fontSize: 12, color: theme().colors.textSecondary }}
          >
            {displayAddr()}
          </RefText>
        </If>
        <If when={props.supportingText}>
          {(txt) => <RefText style={{ fontSize: 11, color: theme().colors.textTertiary }}>{txt()}</RefText>}
        </If>
      </View>
    </View>
  );
}

export function RefButton(props: {
  label: string;
  onPress: MaybeAsync;
  variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-outline";
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  size?: "md" | "lg";
  appearance?: "interface-flow";
}) {
  const mapped = () => {
    if (props.variant === "danger" || props.variant === "danger-outline") return "danger" as const;
    if (props.variant === "ghost") return "ghost" as const;
    if (props.variant === "secondary") return "secondary" as const;
    return "primary" as const;
  };
  return (
    <FresnicaButton
      label={props.loading && props.loadingLabel ? props.loadingLabel : props.label}
      variant={mapped()}
      disabled={props.disabled || props.loading}
      onPress={() => void props.onPress()}
    />
  );
}

export function NativeButton(props: {
  label: string;
  onPress: MaybeAsync;
  variant?: "primary" | "secondary" | "danger" | "danger-outline";
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  size?: "md" | "lg";
  appearance?: "interface-flow";
}) {
  return <RefButton {...props} />;
}

export function SmallCopy(props: { size?: number; color?: string }) {
  return <AppIcon name="copy" size={props.size ?? 16} color={props.color ?? appTheme().colors.textSecondary} />;
}

export function TransactionDetailAction(props: {
  label: string;
  disabled?: boolean;
  busy?: boolean;
  onPress: MaybeAsync;
}) {
  return (
    <FresnicaButton
      label={props.label}
      variant="secondary"
      disabled={props.disabled || props.busy}
      onPress={() => void props.onPress()}
    />
  );
}

export function RefField(props: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  editable?: boolean;
  accessibilityLabel?: string;
  fieldError?: string;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  autoCorrect?: boolean;
  keyboardType?: string;
}) {
  const theme = () => appTheme();
  return (
    <View style={{ gap: 6 }}>
      <RefText style={{ fontSize: 12, fontWeight: "600", color: theme().colors.textSecondary }}>{props.label}</RefText>
      <BaseInput
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        disabled={props.editable === false}
        onChange={(v) => {
          if (props.editable !== false) props.onChangeText(typeof v === "string" ? v : (v as { value: string }).value);
        }}
        style={{
          minHeight: 46,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: props.fieldError ? theme().colors.negative : theme().colors.border,
          paddingHorizontal: 12,
          fontSize: 14,
          color: theme().colors.textPrimary,
          backgroundColor: theme().colors.surface,
        }}
      />
      <If when={props.fieldError}>
        {(err) => (
          <RefText accessibilityLiveRegion="polite" style={{ fontSize: 12, color: theme().colors.negative }}>
            {err()}
          </RefText>
        )}
      </If>
    </View>
  );
}

export type SensitiveTextInputHandle = PassphraseInputHandle;

export function SensitiveField(props: {
  label: string;
  inputRef: RefHolder<SensitiveTextInputHandle>;
  onTextChange?: (value: string) => void;
  placeholder?: string;
  editable?: boolean;
  secureTextEntry?: boolean;
  multiline?: boolean;
  fieldError?: string;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  autoCorrect?: boolean;
}) {
  const val = signal("");
  const revealed = signal(false);
  props.inputRef.current = {
    read: () => val(),
    consume: () => {
      const current = val();
      val.set("");
      return current;
    },
    clear: (notify = true) => {
      val.set("");
      if (notify) props.onTextChange?.("");
    },
  };
  const theme = () => appTheme();
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <RefText style={{ fontSize: 12, fontWeight: "600", color: theme().colors.textSecondary }}>{props.label}</RefText>
        <If when={props.secureTextEntry}>
          <BaseButton
            accessibilityLabel={t("common.toggleVisibility", { label: props.label })}
            onPress={() => revealed.set(!revealed())}
            style={{ paddingHorizontal: 6, paddingVertical: 2 }}
          >
            <RefText style={{ fontSize: 12, fontWeight: "600", color: theme().colors.primary }}>
              {revealed() ? t("common.hide") : t("common.show")}
            </RefText>
          </BaseButton>
        </If>
      </View>
      <BaseInput
        value={val()}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
        masked={Boolean(props.secureTextEntry) && !revealed()}
        disabled={props.editable === false}
        onChange={(next) => {
          if (props.editable === false) return;
          const str = typeof next === "string" ? next : (next as { value: string }).value;
          val.set(str);
          props.onTextChange?.(str);
        }}
        style={{
          minHeight: props.multiline ? 84 : 46,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: props.fieldError ? theme().colors.negative : theme().colors.border,
          paddingHorizontal: 12,
          fontSize: 14,
          color: theme().colors.textPrimary,
          backgroundColor: theme().colors.surface,
        }}
      />
      <If when={props.fieldError}>
        {(err) => (
          <RefText accessibilityLiveRegion="polite" style={{ fontSize: 12, color: theme().colors.negative }}>
            {err()}
          </RefText>
        )}
      </If>
    </View>
  );
}

export function SelectField(props: {
  label: string;
  placeholder: string;
  value: string;
  options: ReadonlyArray<{
    value: string;
    label: string;
    description?: string;
    accessibilityLabel?: string;
  }>;
  disabled?: boolean;
  appearance?: "form";
  onValueChange: (value: string) => void;
}) {
  const theme = () => appTheme();
  return (
    <View style={{ gap: 6 }}>
      <RefText style={{ fontSize: 12, fontWeight: "600", color: theme().colors.textSecondary }}>{props.label}</RefText>
      <If
        when={props.options.length > 0}
        else={<RefText style={{ fontSize: 12, color: theme().colors.textTertiary }}>{props.placeholder}</RefText>}
      >
        <View style={{ gap: 6 }}>
          <Each of={props.options} key={(o) => o.value}>
            {(o) => (
              <BaseButton
                role="radio"
                accessibilityLabel={o().accessibilityLabel ?? o().label}
                accessibilityState={{ selected: props.value === o().value, disabled: props.disabled }}
                disabled={props.disabled}
                onPress={() => {
                  if (!props.disabled) props.onValueChange(o().value);
                }}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: props.value === o().value ? theme().colors.actionPrimary : theme().colors.border,
                  backgroundColor: props.value === o().value ? theme().colors.actionPrimaryMuted : theme().colors.surface,
                  gap: 2,
                }}
              >
                <RefText style={{ fontSize: 14, fontWeight: "600", color: theme().colors.textPrimary }}>{o().label}</RefText>
                <If when={o().description}>
                  {(d) => <RefText numberOfLines={1} style={{ fontSize: 11, color: theme().colors.textSecondary }}>{d()}</RefText>}
                </If>
              </BaseButton>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function PassphrasePrompt(props: {
  embedded?: boolean;
  active?: boolean;
  visible: boolean;
  verification?: boolean;
  destructive?: boolean;
  busy?: boolean;
  description?: string;
  confirmLabel?: string;
  error?: string;
  inputRef: RefHolder<PassphraseInputHandle>;
  hasValue: boolean;
  onPresenceChange: (present: boolean) => void;
  onConfirm: MaybeAsync;
  onCancel: () => void;
  onExpire?: () => void;
}) {
  const theme = () => appTheme();
  const body = () => (
    <View style={{ gap: 10 }}>
      <If when={props.description}>
        {(d) => <RefText style={{ fontSize: 13, color: theme().colors.textSecondary }}>{d()}</RefText>}
      </If>
      <SensitiveField
        label={t("accounts.add.currentPassphrase")}
        placeholder={t("accounts.add.currentPassphrasePlaceholder")}
        inputRef={props.inputRef}
        secureTextEntry
        editable={!props.busy}
        onTextChange={(v) => props.onPresenceChange(v.length > 0)}
      />
      <If when={props.error}>
        {(err) => (
          <RefText role="alert" accessibilityLiveRegion="polite" style={{ fontSize: 12, color: theme().colors.negative }}>
            {err()}
          </RefText>
        )}
      </If>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <RefButton label={t("common.cancel")} variant="secondary" disabled={props.busy} onPress={props.onCancel} />
        </View>
        <View style={{ flex: 1 }}>
          <RefButton
            label={props.confirmLabel ?? t("common.confirm")}
            variant={props.destructive ? "danger" : "primary"}
            disabled={props.busy || !props.hasValue}
            loading={props.busy}
            onPress={props.onConfirm}
          />
        </View>
      </View>
    </View>
  );

  if (props.embedded) {
    return <If when={props.visible}>{body()}</If>;
  }
  return (
    <RefBottomSheet
      visible={props.visible && props.active !== false}
      title={t("accounts.add.currentPassphrase")}
      closeDisabled={props.busy}
      onClose={props.onCancel}
    >
      {body()}
    </RefBottomSheet>
  );
}

export { FresnicaCard };
