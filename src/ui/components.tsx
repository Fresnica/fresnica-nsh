import { Clipboard, Image, Scroll, Text, View, signal } from "nsh";
import { Button, Input, Sheet, Switch } from "nsh/base";
import { Haptics } from "nsh/mobile";
import type { JSX } from "nsh/types";
import { appTheme, statusBanner } from "../state/wallet";
import { FRESNICA_MARK_URI, XLM_AVATAR_URI } from "./brandAssets";
import { accountIdenticonColor } from "./theme";

export function AppBrandMark(props: { label?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: appTheme().spacing.sm }}>
      <Image
        src={FRESNICA_MARK_URI}
        style={{ width: 26, height: 26, borderRadius: appTheme().radii.sm }}
      />
      <Text
        style={{
          fontSize: 20,
          lineHeight: 26,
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
  const size = props.size ?? 38;
  const bg = () => accountIdenticonColor(props.address, appTheme().colors.surface);
  const tag = () => (props.address.length >= 4 ? props.address.slice(-2) : "ST");
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: appTheme().radii.pill,
        backgroundColor: bg(),
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: "#FFFFFF", fontSize: Math.round(size * 0.36), fontWeight: "700" }}>
        {tag()}
      </Text>
    </View>
  );
}

export function TokenAvatar(props: { identity: string; size?: number }) {
  const size = props.size ?? 34;
  if (props.identity === "XLM") {
    return (
      <Image
        src={XLM_AVATAR_URI}
        style={{ width: size, height: size, borderRadius: appTheme().radii.pill }}
      />
    );
  }
  const code = props.identity.split(":")[0] ?? props.identity;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: appTheme().radii.pill,
        backgroundColor: appTheme().colors.actionPrimarySubtle,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: appTheme().colors.onActionPrimarySubtle,
          fontSize: 11,
          fontWeight: "700",
        }}
      >
        {code.slice(0, 4)}
      </Text>
    </View>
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
        minHeight: 52,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: appTheme().spacing.sm,
      }}
    >
      <View style={{ minWidth: 40, alignItems: "flex-start", justifyContent: "center" }}>
        {props.leading}
      </View>
      <View style={{ flex: 1, alignItems: "center", gap: 2 }}>
        <If when={props.eyebrow}>
          {(ey) => (
            <Text
              style={{
                ...appTheme().typography.eyebrow,
                color: appTheme().colors.textSecondary,
              }}
            >
              {ey().toUpperCase()}
            </Text>
          )}
        </If>
        <Text
          style={{
            ...appTheme().typography.sectionTitle,
            color: appTheme().colors.textPrimary,
          }}
        >
          {props.title}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text
              style={{
                ...appTheme().typography.caption,
                color: appTheme().colors.textSecondary,
              }}
            >
              {sub()}
            </Text>
          )}
        </If>
      </View>
      <View style={{ minWidth: 40, alignItems: "flex-end", justifyContent: "center" }}>
        {props.trailing}
      </View>
    </View>
  );
}

export function FresnicaCard(props: { children: JSX.Element; gap?: number }) {
  return (
    <View
      style={{
        backgroundColor: appTheme().colors.surface,
        borderColor: appTheme().colors.border,
        borderWidth: 1,
        borderRadius: appTheme().radii.lg,
        padding: appTheme().spacing.md,
        gap: props.gap ?? 12,
      }}
    >
      {props.children}
    </View>
  );
}

export function SectionTitle(props: { title: string; subtitle?: string; eyebrow?: string }) {
  return (
    <View style={{ gap: appTheme().spacing.xs }}>
      <If when={props.eyebrow}>
        {(ey) => (
          <Text
            style={{
              ...appTheme().typography.eyebrow,
              color: appTheme().colors.textSecondary,
            }}
          >
            {ey().toUpperCase()}
          </Text>
        )}
      </If>
      <Text
        style={{
          ...appTheme().typography.sectionTitle,
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.title}
      </Text>
      <If when={props.subtitle}>
        {(sub) => (
          <Text
            style={{
              ...appTheme().typography.caption,
              color: appTheme().colors.textSecondary,
            }}
          >
            {sub()}
          </Text>
        )}
      </If>
    </View>
  );
}

export function FresnicaButton(props: {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  compact?: boolean;
  disabled?: boolean;
}) {
  const variant = props.variant ?? "primary";
  const compact = props.compact ?? false;

  const bg = () => {
    if (props.disabled) return appTheme().colors.border;
    if (variant === "primary") return appTheme().colors.actionPrimary;
    if (variant === "danger") return appTheme().colors.negative;
    if (variant === "ghost") return "transparent";
    return appTheme().colors.surface;
  };
  const borderCol = () => {
    if (props.disabled) return appTheme().colors.border;
    if (variant === "primary") return appTheme().colors.actionPrimary;
    if (variant === "danger") return appTheme().colors.negative;
    if (variant === "ghost") return "transparent";
    return appTheme().colors.border;
  };
  const textCol = () => {
    if (props.disabled) return appTheme().colors.textTertiary;
    if (variant === "primary") return appTheme().colors.onActionPrimary;
    if (variant === "danger") return appTheme().colors.onDanger;
    return appTheme().colors.textPrimary;
  };

  return (
    <Button
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        minHeight: compact ? 44 : 52,
        backgroundColor: bg(),
        borderColor: borderCol(),
        borderWidth: variant === "ghost" ? 0 : 1,
        borderRadius: appTheme().radii.md,
        paddingVertical: compact ? 8 : 12,
        paddingHorizontal: compact ? 12 : 16,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: textCol(),
          fontSize: compact ? 13 : appTheme().typography.button.fontSize,
          lineHeight: compact ? 18 : appTheme().typography.button.lineHeight,
          fontWeight: appTheme().typography.button.fontWeight,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function SegmentedControl<T extends string>(props: {
  options: Array<{ id: T; label: string }>;
  selected: T;
  onSelect: (id: T) => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 4,
        padding: 4,
        borderRadius: appTheme().radii.lg,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        backgroundColor: appTheme().colors.surface,
      }}
    >
      <Each of={props.options} key={(o) => o.id}>
        {(opt) => (
          <Button
            onPress={() => props.onSelect(opt().id)}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 44,
              paddingVertical: 8,
              paddingHorizontal: 8,
              borderRadius: appTheme().radii.md,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor:
                props.selected === opt().id
                  ? appTheme().colors.actionPrimarySubtle
                  : "transparent",
            }}
          >
            <Text
              style={{
                textAlign: "center",
                fontSize: 13,
                lineHeight: 17,
                fontWeight: props.selected === opt().id ? "700" : "500",
                color:
                  props.selected === opt().id
                    ? appTheme().colors.onActionPrimarySubtle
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
  selected?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      onPress={props.onPress}
      style={{
        minHeight: 36,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: appTheme().radii.pill,
        borderWidth: 1,
        borderColor: props.selected
          ? appTheme().colors.actionPrimaryOutline
          : appTheme().colors.border,
        backgroundColor: props.selected
          ? appTheme().colors.actionPrimarySubtle
          : appTheme().colors.surface,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: props.selected
            ? appTheme().colors.onActionPrimarySubtle
            : appTheme().colors.textPrimary,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function ListRow(props: {
  title: string;
  subtitle?: string;
  leading?: JSX.Element;
  trailingText?: string;
  chevron?: boolean;
  onPress?: () => void;
  actionButton?: JSX.Element;
}) {
  const rowContent = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingVertical: 10,
        borderTopWidth: 1,
        borderColor: appTheme().colors.separatorSubtle,
        gap: appTheme().spacing.sm,
      }}
    >
      <If when={props.leading}>
        {(lead) => <View>{lead()}</View>}
      </If>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            ...appTheme().typography.label,
            color: appTheme().colors.textPrimary,
          }}
        >
          {props.title}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text
              style={{
                ...appTheme().typography.caption,
                color: appTheme().colors.textSecondary,
              }}
            >
              {sub()}
            </Text>
          )}
        </If>
      </View>
      <If when={props.trailingText}>
        {(tr) => (
          <Text
            style={{
              ...appTheme().typography.label,
              color: appTheme().colors.textPrimary,
            }}
          >
            {tr()}
          </Text>
        )}
      </If>
      {props.actionButton}
      <If when={props.chevron}>
        <Text style={{ fontSize: 16, color: appTheme().colors.textTertiary }}>›</Text>
      </If>
    </View>
  );

  if (props.onPress) {
    return (
      <Button onPress={props.onPress} style={{ width: "100%" }}>
        {rowContent}
      </Button>
    );
  }
  return rowContent;
}

export function SwitchRow(props: {
  label: string;
  subtitle?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingVertical: 8,
        gap: appTheme().spacing.md,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            ...appTheme().typography.label,
            color: appTheme().colors.textPrimary,
          }}
        >
          {props.label}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text
              style={{
                ...appTheme().typography.caption,
                color: appTheme().colors.textSecondary,
              }}
            >
              {sub()}
            </Text>
          )}
        </If>
      </View>
      <Switch
        accessibilityLabel={props.label}
        checked={props.checked}
        onChange={(e) => props.onChange(e.checked)}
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

export function hapticLight(): void {
  try {
    Haptics.impact("light");
  } catch {
    // Ignore on platforms without haptics
  }
}

export function hapticSuccess(): void {
  try {
    Haptics.notification("success");
  } catch {
    // Ignore on platforms without haptics
  }
}

export function SubpageHeader(props: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  right?: JSX.Element;
}) {
  return (
    <View
      style={{
        minHeight: 48,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingBottom: 8,
        borderBottomWidth: 1,
        borderColor: appTheme().colors.separatorSubtle,
        gap: 8,
      }}
    >
      <FresnicaButton
        label="Back"
        variant="ghost"
        compact={true}
        onPress={() => {
          hapticLight();
          props.onBack();
        }}
      />
      <View style={{ flex: 1, alignItems: "center" }}>
        <Text
          style={{
            ...appTheme().typography.sectionTitle,
            color: appTheme().colors.textPrimary,
          }}
        >
          {props.title}
        </Text>
        <If when={props.subtitle}>
          {(sub) => (
            <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>{sub()}</Text>
          )}
        </If>
      </View>
      <View style={{ minWidth: 52, alignItems: "flex-end" }}>
        {props.right ?? <View style={{ width: 52 }} />}
      </View>
    </View>
  );
}

export function ActionTile(props: {
  glyph: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      style={{
        flex: 1,
        minHeight: 68,
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingVertical: 10,
        paddingHorizontal: 6,
        borderRadius: appTheme().radii.md,
        backgroundColor: appTheme().colors.surface,
        borderWidth: 1,
        borderColor: appTheme().colors.border,
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 30,
          height: 30,
          borderRadius: 15,
          backgroundColor: appTheme().colors.actionPrimarySubtle,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text
          style={{
            fontSize: 15,
            fontWeight: "700",
            color: appTheme().colors.onActionPrimarySubtle,
          }}
        >
          {props.glyph}
        </Text>
      </View>
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function BottomSheet(props: {
  open: boolean;
  title: string;
  onClose: () => void;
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
      backdropStyle={{
        backgroundColor: appTheme().colors.overlayBackdrop,
      }}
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
        borderTopLeftRadius: appTheme().radii.lg,
        borderTopRightRadius: appTheme().radii.lg,
        borderTopWidth: 1,
        borderColor: appTheme().colors.border,
        paddingHorizontal: appTheme().spacing.md,
        paddingTop: 6,
        paddingBottom: 20,
      }}
    >
      <View style={{ gap: appTheme().spacing.sm }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingBottom: appTheme().spacing.sm,
            borderBottomWidth: 1,
            borderColor: appTheme().colors.separatorSubtle,
          }}
        >
          <Text
            style={{
              ...appTheme().typography.sectionTitle,
              color: appTheme().colors.textPrimary,
            }}
          >
            {props.title}
          </Text>
          <FresnicaButton label="Close" variant="ghost" compact={true} onPress={props.onClose} />
        </View>
        <Scroll style={{ maxHeight: 520 }}>
          <View style={{ gap: 10, paddingBottom: 8 }}>{props.children}</View>
        </Scroll>
      </View>
    </Sheet>
  );
}

export function TransactionResult(props: {
  title: string;
  summary: string;
  hash: string;
  ledger?: number;
  network: "testnet" | "mainnet";
  onDone: () => void;
}) {
  const explorerUrl = () =>
    `https://stellar.expert/explorer/${props.network === "mainnet" ? "public" : "testnet"}/tx/${props.hash}`;
  return (
    <FresnicaCard gap={10}>
      <View
        style={{
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: appTheme().radii.pill,
          backgroundColor: appTheme().colors.positiveMuted,
        }}
      >
        <Text
          style={{
            fontSize: 12,
            fontWeight: "700",
            color: appTheme().colors.positive,
          }}
        >
          {props.title}
        </Text>
      </View>
      <Text style={{ ...appTheme().typography.label, color: appTheme().colors.textPrimary }}>
        {props.summary}
      </Text>
      <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
        {`Ledger ${props.ledger ?? "?"} · Hash: ${props.hash}`}
      </Text>
      <Text style={{ fontSize: 11, color: appTheme().colors.incoming }}>
        {explorerUrl()}
      </Text>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <FresnicaButton
          label="Copy hash"
          variant="secondary"
          compact={true}
          onPress={() => {
            void Clipboard.writeText(props.hash);
            statusBanner.set("Copied transaction hash");
          }}
        />
        <FresnicaButton
          label="Copy explorer link"
          variant="secondary"
          compact={true}
          onPress={() => {
            void Clipboard.writeText(explorerUrl());
            statusBanner.set("Copied Stellar Expert link");
          }}
        />
        <FresnicaButton label="Done" variant="primary" compact={true} onPress={props.onDone} />
      </View>
    </FresnicaCard>
  );
}

export function StateView(props: { title: string; message: string }) {
  return (
    <View
      style={{
        padding: appTheme().spacing.md,
        borderRadius: appTheme().radii.md,
        backgroundColor: appTheme().colors.surfaceMuted,
        gap: 4,
      }}
    >
      <Text style={{ ...appTheme().typography.label, color: appTheme().colors.textPrimary }}>
        {props.title}
      </Text>
      <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
        {props.message}
      </Text>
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
            ...appTheme().typography.caption,
            fontWeight: "600",
            color: appTheme().colors.textSecondary,
          }}
        >
          {props.label}
        </Text>
        <If when={Boolean(props.masked)}>
          <Button
            accessibilityLabel={`Toggle ${props.label} visibility`}
            onPress={() => revealed.set(!revealed())}
            style={{ paddingHorizontal: 6, paddingVertical: 2 }}
          >
            <Text style={{ fontSize: 11, fontWeight: "600", color: appTheme().colors.primary }}>
              {revealed() ? "Hide" : "Show"}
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
          borderRadius: appTheme().radii.md,
          paddingVertical: 10,
          paddingHorizontal: 12,
          color: appTheme().colors.textPrimary,
          backgroundColor: appTheme().colors.background,
          fontSize: 14,
        }}
      />
    </View>
  );
}

// Re-export legacy names cleanly if needed during incremental updates
export {
  FresnicaCard as Card,
  FresnicaButton as PrimaryButton,
};
