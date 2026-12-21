import { Clipboard, Image, Scroll, Text, View, signal } from "nsh";
import { Button, Input, Sheet, Switch } from "nsh/base";
import { Haptics } from "nsh/mobile";
import type { JSX } from "nsh/types";
import { t } from "../i18n";
import { appTheme, externalTokenImagesEnabled, hapticsEnabled, requestTokenIcon, showReserveValue, statusBanner, themeMode, tokenIconCache, useSystemSeparators } from "../state/wallet";
import { FRESNICA_MARK_URI, UNKNOWN_TOKEN_URI, XLM_MARK_DARK_INK_URI, XLM_MARK_LIGHT_INK_URI } from "./brandAssets";
import { AppIcon, type AppIconName, identiconDataUri } from "./icons";

export { AppIcon, type AppIconName } from "./icons";

// Re-exported persisted UI preferences from state/wallet
export { hapticsEnabled, showReserveValue, useSystemSeparators };

export function hapticLight(): void {
  if (!hapticsEnabled()) return;
  try {
    Haptics.impact("light");
  } catch {
    // desktop/headless fallback
  }
}

export function hapticSuccess(): void {
  if (!hapticsEnabled()) return;
  try {
    Haptics.notification("success");
  } catch {
    // desktop/headless fallback
  }
}

export function AppBrandMark(props: { label?: string; size?: number }) {
  const size = props.size ?? 32;
  const inner = Math.round(size * 0.76);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: Math.round(size / 2),
          backgroundColor: "#101312",
          borderWidth: themeMode() === "dark" ? 1 : 0,
          borderColor: appTheme().colors.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Image
          src={FRESNICA_MARK_URI}
          style={{ width: inner, height: inner }}
        />
      </View>
      <Text
        style={{
          fontSize: 23,
          lineHeight: 28,
          fontWeight: "700",
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.label ?? "Fresnica"}
      </Text>
    </View>
  );
}

export function AccountAvatar(props: { address: string; size?: number }) {
  const size = props.size ?? 42;
  return (
    <Image
      src={identiconDataUri(props.address || "STELLAR", themeMode() === "dark")}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
      }}
    />
  );
}

export function TokenAvatar(props: { identity: string; size?: number }) {
  const size = props.size ?? 40;
  const radius = Math.min(Math.round(size / 4), 16);
  const frameBg = () => (themeMode() === "dark" ? appTheme().colors.surfaceMuted : appTheme().colors.background);
  if (props.identity === "XLM" || props.identity === "native:XLM") {
    const markSize = Math.round(size * 0.7);
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: frameBg(),
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Image
          src={themeMode() === "dark" ? XLM_MARK_LIGHT_INK_URI : XLM_MARK_DARK_INK_URI}
          style={{ width: markSize, height: markSize }}
        />
      </View>
    );
  }
  const resolvedSrc = () => {
    if (!externalTokenImagesEnabled()) return UNKNOWN_TOKEN_URI;
    const cachedUri = tokenIconCache()[props.identity];
    if (cachedUri) return cachedUri;
    queueMicrotask(() => requestTokenIcon(props.identity));
    return UNKNOWN_TOKEN_URI;
  };
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: frameBg(),
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Image
        src={resolvedSrc()}
        style={{ width: size, height: size, borderRadius: radius }}
      />
    </View>
  );
}

export function PrimaryTabHeader(props: {
  title?: string;
  brand?: boolean;
  trailing?: JSX.Element;
}) {
  return (
    <View
      style={{
        minHeight: 56,
        paddingHorizontal: 16,
        paddingVertical: 10,
        backgroundColor: appTheme().colors.surface,
        borderBottomWidth: 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      }}
    >
      <If
        when={Boolean(props.brand)}
        else={
          <Text
            style={{
              fontSize: 26,
              lineHeight: 32,
              fontWeight: "700",
              color: appTheme().colors.textPrimary,
            }}
          >
            {props.title ?? ""}
          </Text>
        }
      >
        <AppBrandMark size={30} />
      </If>
      <If when={props.trailing}>
        {(tr) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>{tr()}</View>
        )}
      </If>
    </View>
  );
}

export function IconButton(props: {
  icon: AppIconName;
  accessibilityLabel: string;
  onPress: () => void;
  size?: number;
  color?: string;
  disabled?: boolean;
}) {
  return (
    <Button
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <AppIcon
        name={props.icon}
        size={props.size ?? 20}
        color={props.color ?? appTheme().colors.textPrimary}
        strokeWidth={1.85}
      />
    </Button>
  );
}

export function Header(props: {
  title: string;
  eyebrow?: string;
  subtitle?: string;
  leading?: JSX.Element;
  trailing?: JSX.Element;
}) {
  return (
    <View
      style={{
        minHeight: 54,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 10,
        paddingVertical: 6,
        backgroundColor: appTheme().colors.surface,
        borderBottomWidth: 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
        gap: 8,
      }}
    >
      <View style={{ minWidth: 44, alignItems: "flex-start", justifyContent: "center" }}>
        {props.leading}
      </View>
      <View style={{ flex: 1, alignItems: "center", gap: 1 }}>
        <If when={props.eyebrow}>
          {(ey) => (
            <Text
              style={{
                ...appTheme().typography.eyebrow,
                color: appTheme().colors.textTertiary,
              }}
            >
              {ey().toUpperCase()}
            </Text>
          )}
        </If>
        <Text
          style={{
            fontSize: 18,
            lineHeight: 22,
            fontWeight: "700",
            color: appTheme().colors.textPrimary,
          }}
        >
          {props.title}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text
              style={{
                fontSize: 12,
                lineHeight: 16,
                color: appTheme().colors.textSecondary,
              }}
            >
              {sub()}
            </Text>
          )}
        </If>
      </View>
      <View style={{ minWidth: 44, alignItems: "flex-end", justifyContent: "center" }}>
        {props.trailing}
      </View>
    </View>
  );
}

export function SubpageHeader(props: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  trailing?: JSX.Element;
}) {
  return (
    <Header
      title={props.title}
      subtitle={props.subtitle}
      leading={
        <Button
          accessibilityLabel={t("common.back")}
          onPress={() => {
            hapticLight();
            props.onBack();
          }}
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <AppIcon name="arrowLeft" size={22} color={appTheme().colors.textPrimary} strokeWidth={2} />
        </Button>
      }
      trailing={props.trailing}
    />
  );
}

export function FresnicaCard(props: { children: JSX.Element; gap?: number; padding?: number }) {
  return (
    <View
      style={{
        backgroundColor: appTheme().colors.surface,
        borderColor: appTheme().colors.separatorSubtle,
        borderWidth: 1,
        borderRadius: appTheme().radii.lg,
        padding: props.padding ?? 16,
        gap: props.gap ?? 12,
      }}
    >
      {props.children}
    </View>
  );
}

export function GroupedCard(props: { children: JSX.Element }) {
  return (
    <View
      style={{
        backgroundColor: appTheme().colors.surface,
        borderColor: appTheme().colors.separatorSubtle,
        borderWidth: 1,
        borderRadius: 16,
        overflow: "hidden",
      }}
    >
      {props.children}
    </View>
  );
}

export function SettingsIconTile(props: { name: AppIconName }) {
  return (
    <View
      style={{
        width: 39,
        height: 39,
        borderRadius: 12,
        backgroundColor: appTheme().colors.surfaceMuted,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <AppIcon name={props.name} size={18} color={appTheme().colors.textSecondary} strokeWidth={1.8} />
    </View>
  );
}

export function SectionTitle(props: { title: string; subtitle?: string; eyebrow?: string }) {
  return (
    <View style={{ gap: 2 }}>
      <If when={props.eyebrow}>
        {(ey) => (
          <Text
            style={{
              ...appTheme().typography.eyebrow,
              color: appTheme().colors.textTertiary,
            }}
          >
            {ey().toUpperCase()}
          </Text>
        )}
      </If>
      <Text
        style={{
          fontSize: 15,
          lineHeight: 20,
          fontWeight: "600",
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.title}
      </Text>
      <If when={props.subtitle}>
        {(sub) => (
          <Text style={{ fontSize: 12, lineHeight: 16, color: appTheme().colors.textSecondary }}>
            {sub()}
          </Text>
        )}
      </If>
    </View>
  );
}

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outlinePrimary"
  | "surface"
  | "dark"
  | "danger"
  | "subtle"
  | "ghost";

export function FresnicaButton(props: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  compact?: boolean;
  icon?: AppIconName;
  accessibilityLabel?: string;
}) {
  const variant = props.variant ?? "primary";
  const bg = () => {
    const c = appTheme().colors;
    if (variant === "primary") return props.disabled ? c.disabledPrimary : c.actionPrimary;
    if (variant === "danger") return c.negative;
    if (variant === "subtle") return c.actionPrimarySubtle;
    if (variant === "dark") return c.surfaceStrong;
    if (variant === "ghost") return "transparent";
    return c.surface;
  };
  const fg = () => {
    const c = appTheme().colors;
    if (variant === "primary") return props.disabled ? c.disabledPrimaryText : c.onActionPrimary;
    if (variant === "danger") return c.onDanger;
    if (variant === "subtle") return c.onActionPrimarySubtle;
    if (variant === "dark") return c.onSurfaceStrong;
    if (variant === "outlinePrimary") return c.actionPrimary;
    return c.textPrimary;
  };
  const border = () => {
    const c = appTheme().colors;
    if (variant === "outlinePrimary") return c.actionPrimary;
    if (variant === "secondary" || variant === "surface") return c.border;
    return bg();
  };
  return (
    <Button
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        backgroundColor: bg(),
        borderColor: border(),
        borderWidth: variant === "primary" || variant === "danger" || variant === "subtle" || variant === "dark" || variant === "ghost" ? 0 : 1,
        borderRadius: props.compact ? 10 : 14,
        minHeight: props.compact ? 38 : 52,
        paddingVertical: props.compact ? 8 : 14,
        paddingHorizontal: props.compact ? 12 : 16,
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "row",
        gap: 8,
        opacity: props.disabled && variant !== "primary" ? 0.5 : 1,
      }}
    >
      <If when={props.icon}>
        {(ic) => <AppIcon name={ic()} size={props.compact ? 15 : 18} color={fg()} strokeWidth={2} />}
      </If>
      <Text
        style={{
          color: fg(),
          fontSize: props.compact ? 13 : 15,
          lineHeight: props.compact ? 17 : 19,
          fontWeight: "600",
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function StatusPill(props: {
  label: string;
  tone?: "primary" | "warning" | "danger" | "neutral";
}) {
  const tone = props.tone ?? "neutral";
  const bg = () => {
    if (tone === "primary") return appTheme().colors.actionPrimarySubtle;
    if (tone === "warning") return appTheme().colors.warningMuted;
    if (tone === "danger") return appTheme().colors.negativeMuted;
    return appTheme().colors.surfaceMuted;
  };
  const fg = () => {
    if (tone === "primary") return appTheme().colors.onActionPrimarySubtle;
    if (tone === "warning") return appTheme().colors.warning;
    if (tone === "danger") return appTheme().colors.negative;
    return appTheme().colors.textSecondary;
  };
  return (
    <View
      style={{
        backgroundColor: bg(),
        borderRadius: appTheme().radii.pill,
        paddingHorizontal: 10,
        paddingVertical: 4,
      }}
    >
      <Text style={{ color: fg(), fontSize: 11, fontWeight: "700" }}>{props.label}</Text>
    </View>
  );
}

export function SelectPill(props: {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <Button
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        backgroundColor: appTheme().colors.surface,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: "600", color: appTheme().colors.textPrimary }}>
        {props.label}
      </Text>
      <AppIcon name="chevronDown" size={15} color={appTheme().colors.textSecondary} strokeWidth={2} />
    </Button>
  );
}

export function SearchBar(props: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  accessibilityLabel?: string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 46,
        paddingHorizontal: 14,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: appTheme().colors.separatorSubtle,
        backgroundColor: appTheme().colors.surface,
      }}
    >
      <AppIcon name="search" size={18} color={appTheme().colors.textSecondary} strokeWidth={1.9} />
      <Input
        accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
        placeholder={props.placeholder}
        value={props.value}
        onChange={(e) => props.onChange(e.value)}
        style={{
          flex: 1,
          borderWidth: 0,
          paddingVertical: 8,
          paddingHorizontal: 0,
          fontSize: 15,
          color: appTheme().colors.textPrimary,
          placeholderColor: appTheme().colors.textTertiary,
          backgroundColor: appTheme().colors.surface,
        }}
      />
      <If when={props.value.length > 0}>
        <Button
          accessibilityLabel={t("common.clearSearch")}
          onPress={() => props.onChange("")}
          style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
        >
          <AppIcon name="x" size={16} color={appTheme().colors.textTertiary} strokeWidth={2} />
        </Button>
      </If>
    </View>
  );
}

export function SegmentedControl<T extends string>(props: {
  options: { id: T; label: string }[];
  selected: T;
  onSelect: (id: T) => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        padding: 4,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: appTheme().colors.separatorSubtle,
        backgroundColor: appTheme().colors.surface,
        gap: 2,
      }}
    >
      <Each of={props.options} key={(o) => o.id}>
        {(opt) => (
          <Button
            accessibilityLabel={opt().label}
            onPress={() => {
              hapticLight();
              props.onSelect(opt().id);
            }}
            style={{
              flex: 1,
              minHeight: 38,
              borderRadius: 10,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 8,
              backgroundColor:
                props.selected === opt().id
                  ? appTheme().colors.actionPrimarySubtle
                  : appTheme().colors.surface,
            }}
          >
            <Text
              style={{
                fontSize: 14,
                fontWeight: props.selected === opt().id ? "600" : "500",
                color:
                  props.selected === opt().id
                    ? appTheme().colors.textPrimary
                    : appTheme().colors.textSecondary,
              }}
            >
              {opt().label}
            </Text>
          </Button>
        )}
      </Each>
    </View>
  );
}

export function SelectableChip(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
  removable?: boolean;
}) {
  return (
    <Button
      accessibilityLabel={props.label}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: appTheme().colors.surface,
        borderColor: props.selected ? appTheme().colors.actionPrimary : appTheme().colors.border,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 8,
        minHeight: 38,
      }}
    >
      <Text
        style={{
          color: props.selected ? appTheme().colors.actionPrimary : appTheme().colors.textPrimary,
          fontSize: 13,
          fontWeight: "600",
        }}
      >
        {props.label}
      </Text>
      <If when={Boolean(props.removable)}>
        <AppIcon
          name="x"
          size={13}
          color={props.selected ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary}
          strokeWidth={2.2}
        />
      </If>
    </Button>
  );
}

export function ListRow(props: {
  title: string;
  subtitle?: string;
  value?: string;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  navigation?: boolean;
  appearance?: "default" | "settings";
  last?: boolean;
  selected?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const isSettings = props.appearance === "settings";
  const rowContent = () => (
    <View
      style={{
        minHeight: isSettings ? 60 : 56,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
        backgroundColor: props.selected
          ? appTheme().colors.actionPrimarySubtle
          : appTheme().colors.surface,
      }}
    >
      <If when={props.leading}>
        {(lead) => <View style={{ alignItems: "center", justifyContent: "center" }}>{lead()}</View>}
      </If>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            fontSize: 15,
            lineHeight: 20,
            fontWeight: "600",
            color: appTheme().colors.textPrimary,
          }}
        >
          {props.title}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text
              style={{
                fontSize: 12,
                lineHeight: 16,
                color: appTheme().colors.textSecondary,
              }}
            >
              {sub()}
            </Text>
          )}
        </If>
      </View>
      <If when={props.value}>
        {(val) => (
          <Text
            style={{
              fontSize: 13,
              lineHeight: 18,
              color: appTheme().colors.textSecondary,
            }}
          >
            {val()}
          </Text>
        )}
      </If>
      <If
        when={props.trailing}
        else={
          <If when={Boolean(props.navigation)}>
            <AppIcon name="chevronRight" size={16} color={appTheme().colors.textTertiary} strokeWidth={2} />
          </If>
        }
      >
        {(tr) => <View style={{ alignItems: "flex-end", justifyContent: "center" }}>{tr()}</View>}
      </If>
    </View>
  );

  if (props.onPress) {
    return (
      <Button
        accessibilityLabel={props.accessibilityLabel ?? props.title}
        onPress={() => {
          hapticLight();
          props.onPress?.();
        }}
        style={{ width: "100%" }}
      >
        {rowContent()}
      </Button>
    );
  }
  return rowContent();
}

export function AppSwitchRow(props: {
  title: string;
  subtitle?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  last?: boolean;
}) {
  return (
    <View
      style={{
        minHeight: 58,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
        backgroundColor: appTheme().colors.surface,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 15, lineHeight: 20, fontWeight: "600", color: appTheme().colors.textPrimary }}>
          {props.title}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text style={{ fontSize: 12, lineHeight: 16, color: appTheme().colors.textSecondary }}>
              {sub()}
            </Text>
          )}
        </If>
      </View>
      <Switch
        accessibilityLabel={props.title}
        checked={props.checked}
        onChange={(e) => {
          hapticLight();
          props.onChange(e.checked);
        }}
        trackStyle={{
          width: 48,
          height: 28,
          borderRadius: appTheme().radii.pill,
          padding: 3,
          justifyContent: "center",
          alignItems: props.checked ? "flex-end" : "flex-start",
          backgroundColor: props.checked
            ? appTheme().colors.actionPrimary
            : appTheme().colors.border,
        }}
        thumbStyle={{
          width: 22,
          height: 22,
          borderRadius: appTheme().radii.pill,
          backgroundColor: "#FFFFFF",
        }}
      />
    </View>
  );
}

export function BottomSheet(props: {
  open: boolean;
  title: string;
  onClose: () => void;
  headerTrailing?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <Sheet
      open={props.open}
      side="bottom"
      closeOnSwipe={true}
      closeOnBackdropPress={true}
      closeOnEscape={true}
      grabber={true}
      accessibilityLabel={props.title}
      onOpenChange={(e) => {
        if (!e.open) props.onClose();
      }}
      backdropStyle={{ backgroundColor: appTheme().colors.overlayBackdrop }}
      grabberStyle={{
        width: 38,
        height: 4,
        borderRadius: 2,
        backgroundColor: appTheme().colors.border,
        alignSelf: "center",
        marginTop: 8,
        marginBottom: 4,
      }}
      popupStyle={{
        width: "100%",
        maxHeight: "86%",
        backgroundColor: appTheme().colors.surface,
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        borderTopWidth: 1,
        borderColor: appTheme().colors.separatorSubtle,
        paddingTop: 6,
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <Scroll style={{ maxHeight: 560 }}>
        <View
          style={{
            paddingHorizontal: 18,
            paddingTop: 6,
            paddingBottom: 28,
            gap: 14,
            backgroundColor: appTheme().colors.surface,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <Text
              style={{
                fontSize: 18,
                lineHeight: 22,
                fontWeight: "700",
                color: appTheme().colors.textPrimary,
              }}
            >
              {props.title}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              {props.headerTrailing}
              <IconButton
                icon="x"
                accessibilityLabel={t("common.dismiss")}
                onPress={props.onClose}
                size={18}
                color={appTheme().colors.textSecondary}
              />
            </View>
          </View>
          {props.children}
        </View>
      </Scroll>
    </Sheet>
  );
}

export function StatusToast(props: { message: string; onDismiss: () => void }) {
  return (
    <View
      style={{
        marginHorizontal: 12,
        marginVertical: 6,
        backgroundColor: appTheme().colors.surfaceStrong,
        borderRadius: 12,
        paddingVertical: 8,
        paddingHorizontal: 12,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
      }}
    >
      <Text
        style={{
          flex: 1,
          fontSize: 13,
          lineHeight: 18,
          color: appTheme().colors.onSurfaceStrong,
          fontWeight: "500",
        }}
      >
        {props.message}
      </Text>
      <Button
        accessibilityLabel={t("common.dismissNotification")}
        onPress={props.onDismiss}
        style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
      >
        <AppIcon name="x" size={16} color={appTheme().colors.onSurfaceStrongMuted} strokeWidth={2} />
      </Button>
    </View>
  );
}

export function CopyAddressButton(props: { address: string; label?: string }) {
  return (
    <Button
      accessibilityLabel={props.label ?? t("common.copyAddress")}
      onPress={() => {
        hapticLight();
        void Clipboard.writeText(props.address);
        statusBanner.set(t("common.copiedAddress"));
      }}
      style={{
        width: 40,
        height: 40,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <AppIcon name="copy" size={18} color={appTheme().colors.textSecondary} strokeWidth={1.85} />
    </Button>
  );
}

export function ReviewDetails(props: {
  title: string;
  rows: { label: string; value: string }[];
}) {
  return (
    <GroupedCard>
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderBottomColor: appTheme().colors.separatorSubtle,
        }}
      >
        <Text style={{ fontSize: 15, fontWeight: "700", color: appTheme().colors.textPrimary }}>
          {props.title}
        </Text>
      </View>
      <Each of={props.rows} key={(r) => r.label}>
        {(row) => (
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              paddingHorizontal: 14,
              paddingVertical: 11,
              borderBottomWidth: 1,
              borderBottomColor: appTheme().colors.separatorSubtle,
            }}
          >
            <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
              {row().label}
            </Text>
            <Text
              style={{
                fontSize: 13,
                color: appTheme().colors.textPrimary,
                fontWeight: "600",
                flexShrink: 1,
              }}
            >
              {row().value}
            </Text>
          </View>
        )}
      </Each>
    </GroupedCard>
  );
}

export function TransactionResult(props: {
  title: string;
  hash?: string;
  subtitle?: string;
  summary?: string;
  ledger?: number;
  network?: string;
  onDone: () => void;
}) {
  return (
    <FresnicaCard gap={14}>
      <View style={{ alignItems: "center", gap: 8, paddingVertical: 6 }}>
        <View
          style={{
            width: 48,
            height: 48,
            borderRadius: 24,
            backgroundColor: appTheme().colors.actionPrimarySubtle,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <AppIcon name="check" size={24} color={appTheme().colors.primary} strokeWidth={2.4} />
        </View>
        <Text style={{ fontSize: 18, fontWeight: "700", color: appTheme().colors.textPrimary }}>
          {props.title}
        </Text>
        <If when={props.subtitle ?? props.summary}>
          {(sub) => (
            <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary, textAlign: "center" }}>
              {sub()}
            </Text>
          )}
        </If>
        <If when={props.ledger !== undefined}>
          <Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>
            {`Ledger ${props.ledger}${props.network ? ` · ${props.network}` : ""}`}
          </Text>
        </If>
      </View>
      <If when={props.hash}>
        {(h) => (
          <View
            style={{
              padding: 12,
              borderRadius: 12,
              backgroundColor: appTheme().colors.surfaceMuted,
              gap: 4,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: "600", color: appTheme().colors.textTertiary }}>
              {t("common.txHash")}
            </Text>
            <Text style={{ fontSize: 12, color: appTheme().colors.textPrimary }}>{h()}</Text>
          </View>
        )}
      </If>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <If when={props.hash}>
          {(h) => (
            <View style={{ flex: 1 }}>
              <FresnicaButton
                label={t("common.copyHash")}
                variant="secondary"
                icon="copy"
                onPress={() => {
                  void Clipboard.writeText(h());
                  statusBanner.set(t("common.copiedHash"));
                }}
              />
            </View>
          )}
        </If>
        <View style={{ flex: 1 }}>
          <FresnicaButton label={t("common.done")} onPress={props.onDone} />
        </View>
      </View>
    </FresnicaCard>
  );
}

export function StateView(props: { title: string; message: string; icon?: AppIconName }) {
  return (
    <View
      style={{
        padding: 20,
        borderRadius: 16,
        backgroundColor: appTheme().colors.surfaceMuted,
        alignItems: "center",
        gap: 6,
      }}
    >
      <If when={props.icon}>
        {(ic) => <AppIcon name={ic()} size={22} color={appTheme().colors.textTertiary} strokeWidth={1.8} />}
      </If>
      <Text style={{ fontSize: 15, fontWeight: "600", color: appTheme().colors.textPrimary }}>
        {props.title}
      </Text>
      <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>{props.message}</Text>
    </View>
  );
}

export function FieldInput(props: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  masked?: boolean;
}) {
  const revealed = signal(false);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text
          style={{
            fontSize: 12,
            fontWeight: "600",
            color: appTheme().colors.textSecondary,
          }}
        >
          {props.label}
        </Text>
        <If when={Boolean(props.masked)}>
          <Button
            accessibilityLabel={t("common.toggleVisibility", { label: props.label })}
            onPress={() => revealed.set(!revealed())}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 6,
              paddingVertical: 2,
            }}
          >
            <AppIcon
              name={revealed() ? "eyeOff" : "eye"}
              size={14}
              color={appTheme().colors.primary}
              strokeWidth={2}
            />
            <Text style={{ fontSize: 12, fontWeight: "600", color: appTheme().colors.primary }}>
              {revealed() ? t("common.hide") : t("common.show")}
            </Text>
          </Button>
        </If>
      </View>
      <Input
        accessibilityLabel={props.label}
        placeholder={props.placeholder}
        value={props.value}
        masked={Boolean(props.masked) && !revealed()}
        onChange={(e) => props.onChange(e.value)}
        style={{
          borderColor: appTheme().colors.border,
          borderWidth: 1,
          borderRadius: 12,
          paddingVertical: 11,
          paddingHorizontal: 13,
          color: appTheme().colors.textPrimary,
          placeholderColor: appTheme().colors.textTertiary,
          backgroundColor: appTheme().colors.background,
          fontSize: 15,
        }}
      />
    </View>
  );
}

export function AmountHeroBox(props: {
  label?: string;
  labelTrailing?: JSX.Element;
  accessibilityLabel: string;
  value?: string;
  placeholder?: string;
  onChange?: (value: string) => void;
  readOnlyDisplay?: string;
  trailing: JSX.Element;
  badge?: JSX.Element;
  footer?: JSX.Element;
}) {
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        backgroundColor: appTheme().colors.surface,
        padding: 14,
        gap: 10,
      }}
    >
      <If when={Boolean(props.label || props.labelTrailing)}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <If when={props.label}>
            {(lbl) => (
              <Text style={{ fontSize: 13, fontWeight: "700", color: appTheme().colors.textSecondary }}>
                {lbl()}
              </Text>
            )}
          </If>
          <If when={props.labelTrailing}>{(el) => el()}</If>
        </View>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <If
          when={props.onChange !== undefined}
          else={
            <Text
              style={{
                flex: 1,
                fontSize: 28,
                lineHeight: 36,
                fontWeight: "700",
                color:
                  !props.readOnlyDisplay || props.readOnlyDisplay === "0"
                    ? appTheme().colors.textTertiary
                    : appTheme().colors.textPrimary,
              }}
            >
              {props.readOnlyDisplay ?? "0"}
            </Text>
          }
        >
          <Input
            accessibilityLabel={props.accessibilityLabel}
            placeholder={props.placeholder ?? "0"}
            value={props.value ?? ""}
            onChange={(e) => props.onChange?.(e.value)}
            style={{
              flex: 1,
              borderWidth: 0,
              backgroundColor: "transparent",
              paddingVertical: 4,
              paddingHorizontal: 0,
              fontSize: 28,
              fontWeight: "700",
              color: appTheme().colors.textPrimary,
              placeholderColor: appTheme().colors.textTertiary,
            }}
          />
        </If>
        {props.trailing}
      </View>
      <If when={props.badge}>{(b) => b()}</If>
      <If when={props.footer}>
        {(f) => (
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: appTheme().colors.separatorSubtle,
              paddingTop: 10,
            }}
          >
            {f()}
          </View>
        )}
      </If>
    </View>
  );
}

export function ReviewAssetHero(props: {
  identity: string;
  amount: string;
  code: string;
  label?: string;
  subtitle?: string;
}) {
  return (
    <View style={{ alignItems: "center", paddingVertical: 10, gap: 6 }}>
      <If when={props.label}>
        {(lbl) => (
          <Text style={{ fontSize: 12, fontWeight: "700", color: appTheme().colors.textSecondary }}>
            {lbl()}
          </Text>
        )}
      </If>
      <TokenAvatar identity={props.identity} size={56} />
      <Text style={{ fontSize: 28, lineHeight: 34, fontWeight: "700", color: appTheme().colors.textPrimary }}>
        {props.amount} {props.code}
      </Text>
      <If when={props.subtitle}>
        {(sub) => (
          <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>
            {sub()}
          </Text>
        )}
      </If>
    </View>
  );
}

export function StickyBottomBar(props: { children: JSX.Element }) {
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingTop: 10,
        paddingBottom: 14,
        borderTopWidth: 1,
        borderTopColor: appTheme().colors.separatorSubtle,
        backgroundColor: appTheme().colors.surface,
        gap: 8,
      }}
    >
      {props.children}
    </View>
  );
}

export { FresnicaCard as Card, FresnicaButton as PrimaryButton };
