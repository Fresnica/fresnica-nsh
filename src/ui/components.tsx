import { createResultResolver } from "../core/submission/journal";
import { submissionJournalRows } from "../state/wallet";
import { Clipboard, Image, Scroll, Text, View, cleanup, effect, platform, signal, type ViewRef } from "nsh";
import { protectDialogOf } from "nsh-privacy-shield";
import { createSecureSheetGate } from "../core/secureSheetGate";
import { Button, Input } from "nsh/base";
import { Haptics } from "nsh/mobile";
import type { JSX } from "nsh/types";
import { Button as UiButton, Card as UiCard, Chip as UiChip, Dialog as UiDialog, Divider, Field as UiField, Header as UiHeader, IconButton as UiIconButton, InlineMessage, ListRow as UiListRow, Modal as UiModal, Progress, Screen, SearchField as UiSearchField, SegmentedControl as UiSegmentedControl, Skeleton, StateView as UiStateView, StatusBadge as UiStatusBadge, SwitchRow as UiSwitchRow, Toast as UiToast, Typography, themes as uiThemes } from "fresnica-ui-nsh";
import { toUiNshTheme } from "./toUiNshTheme";
import { t } from "../i18n";
import { appTheme, externalTokenImagesEnabled, hapticsEnabled, requestTokenIcon, screenCaptureProtectionEnabled, showReserveValue, statusBanner, themeMode, tokenIconCache, useSystemSeparators } from "../state/wallet";
import { FRESNICA_MARK_URI, UNKNOWN_TOKEN_URI, XLM_MARK_DARK_INK_URI, XLM_MARK_LIGHT_INK_URI } from "./brandAssets";
import { AppIcon, type AppIconName, identiconDataUri } from "./icons";
import { accountAvatarPort } from "../state/accountAvatars";
import { accountAvatarAddress, type AccountAvatarPort } from "../core/ref/AccountAvatars";
import { formatPublicAddress } from "../core/ref/formatPublicAddress";
import { discreetAccountLabel } from "../core/ref/discreetAccountLabel";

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

export function AccountAvatar(props: { address: string; size?: number; active?:boolean }) {
  const size = props.size ?? 42;
  let observed:{key:string;service:AccountAvatarPort;revision:number}|undefined;
  const key=()=>accountAvatarAddress(props.address);
  const remote=()=>{const service=accountAvatarPort(),address=key();return address&&service?.allowsOnline(address)?service.read(address):undefined;};
  effect(()=>{
    const service=accountAvatarPort(),address=key(),uri=remote(),snapshot=service?.getSnapshot();
    if(props.active===false||!service||!address||!service.allowsOnline(address)||!snapshot){observed=undefined;return;}
    if(uri){observed={key:address,service,revision:snapshot.revision};return;}
    // Original component permits an expiry refresh but avoids mounted rows
    // reclaiming each other's capacity-evicted images.
    const onlyExpired=observed?.key===address&&observed.service===service&&observed.revision===snapshot.revision;
    const owner=new AbortController();void service.load(address,owner.signal,{onlyExpired}).catch(()=>undefined);
    return ()=>owner.abort();
  });
  return (
    <Image
      src={remote()??identiconDataUri(props.address || "STELLAR", themeMode() === "dark")}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
      }}
    />
  );
}

// Adapted from RN AccountIdentityCard: one centered identity geometry, with an
// optional caller-owned explicit address row. Hidden addresses never reach
// visible or accessibility text; the caller keeps copy/reveal consent separate.
export type AccountIdentityProps = Readonly<{
  address:string; name:string; avatar?:JSX.Element; avatarSize?:number;
  showAddress?:boolean; fullAddress?:boolean; addressContent?:JSX.Element;
  nameAccessory?:JSX.Element; supportingText?:string;
}>;
export function AccountIdentity(props:AccountIdentityProps) {
  const label=()=>props.showAddress===false
    ? discreetAccountLabel({label:props.name,address:props.address})??t("home.privacy.accountHidden")
    : props.name.trim()||formatPublicAddress(props.address);
  return <View style={{flex:1,minWidth:0,flexDirection:"row",alignItems:"center",gap:12}}>
    {props.avatar??<AccountAvatar address={props.address} size={props.avatarSize??40}/>}
    <View style={{flex:1,minWidth:0,gap:4}}>
      <View style={{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:6}}>
        <Text style={{fontSize:14,lineHeight:20,fontWeight:"700",color:appTheme().colors.textPrimary,flexShrink:1}}>{label()}</Text>
        {props.nameAccessory}
      </View>
      <If when={props.showAddress!==false}>
        {props.addressContent??<Text accessibilityLabel={props.address} style={{...appTheme().typography.caption,color:appTheme().colors.textSecondary}}>{props.fullAddress?props.address:formatPublicAddress(props.address)}</Text>}
      </If>
      <If when={props.supportingText}>{v=><Text style={{...appTheme().typography.caption,color:appTheme().colors.textSecondary}}>{v()}</Text>}</If>
    </View>
  </View>;
}
export function AccountIdentityCard(props:AccountIdentityProps & Readonly<{
  presentation?:"field"|"selectable"|"card"; trailing?:JSX.Element; onPress?:()=>void; selected?:boolean; accessibilityLabel?:string;
}>) {
  const style=()=>({flexDirection:"row" as const,alignItems:"center" as const,gap:12,
    paddingHorizontal:props.presentation==="selectable"?4:16,paddingVertical:props.presentation==="selectable"?4:16,
    minHeight:props.presentation==="selectable"?52:0,borderRadius:14,
    borderWidth:props.presentation==="field"?1:0,borderColor:appTheme().colors.border,
    backgroundColor:props.presentation==="selectable"?(props.selected?appTheme().colors.actionPrimarySubtle:"transparent"):appTheme().colors.surfaceMuted});
  const content=()=> <><AccountIdentity {...props}/>{props.trailing}</>;
  return <If when={Boolean(props.onPress)} else={<View style={style()}>{content()}</View>}>
    <Button style={style()} accessibilityLabel={props.showAddress===false?(discreetAccountLabel({label:props.name,address:props.address})??t("home.privacy.accountHidden")):(props.accessibilityLabel??[props.name,props.address,props.supportingText].filter(Boolean).join(", "))}
      accessibilityState={{selected:props.selected}} onPress={()=>{hapticLight();props.onPress?.();}}>{content()}</Button>
  </If>;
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
    <UiIconButton
      label={props.accessibilityLabel}
      disabled={props.disabled}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      icon={
        <AppIcon
          name={props.icon}
          size={props.size ?? 20}
          color={props.color ?? appTheme().colors.textPrimary}
          strokeWidth={1.85}
        />
      }
    />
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
    <UiHeader
      title={props.title}
      subtitle={props.subtitle}
      backAccessibilityLabel={t("common.back")}
      onBack={() => {
        hapticLight();
        props.onBack();
      }}
      leading={<AppIcon name="arrowLeft" size={22} color={appTheme().colors.textPrimary} strokeWidth={2} />}
      trailing={props.trailing}
    />
  );
}

export function FresnicaCard(props: { children: JSX.Element; gap?: number; padding?: number }) {
  return (
    <UiCard
      variant="default"
      borderColor={appTheme().colors.separatorSubtle}
      padding={props.padding ?? 16}
      gap={props.gap ?? 12}
    >
      {props.children}
    </UiCard>
  );
}

export function GroupedCard(props: { children: JSX.Element }) {
  return (
    <UiCard variant="grouped" borderColor={appTheme().colors.separatorSubtle}>
      {props.children}
    </UiCard>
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
  const mappedVariant = () => {
    if (variant === "danger") return "danger" as const;
    if (variant === "ghost") return "quiet" as const;
    if (variant === "secondary" || variant === "surface" || variant === "outlinePrimary") return "secondary" as const;
    return "primary" as const;
  };
  const buttonTheme = () => {
    const base = toUiNshTheme(appTheme(), uiThemes.light);
    const c = appTheme().colors;
    if (variant === "subtle") {
      return { ...base, colors: { ...base.colors, primary: c.actionPrimarySubtle, onPrimary: c.onActionPrimarySubtle } };
    }
    if (variant === "dark") {
      return { ...base, colors: { ...base.colors, primary: c.surfaceStrong, onPrimary: c.onSurfaceStrong } };
    }
    if (variant === "secondary" || variant === "surface") {
      return { ...base, colors: { ...base.colors, primary: c.textPrimary } };
    }
    if (variant === "ghost") {
      return { ...base, colors: { ...base.colors, primary: c.textPrimary } };
    }
    return base;
  };
  const iconColor = () => {
    const c = appTheme().colors;
    if (variant === "primary") return c.onActionPrimary;
    if (variant === "danger") return c.onDanger;
    if (variant === "subtle") return c.onActionPrimarySubtle;
    if (variant === "dark") return c.onSurfaceStrong;
    if (variant === "outlinePrimary") return c.actionPrimary;
    return c.textPrimary;
  };

  return (
    <UiButton
      theme={buttonTheme()}
      label={props.label}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      variant={mappedVariant()}
      size={props.compact ? "sm" : "md"}
      disabled={props.disabled}
      icon={
        props.icon ? (
          <AppIcon name={props.icon} size={props.compact ? 15 : 18} color={iconColor()} strokeWidth={2} />
        ) : undefined
      }
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
    />
  );
}

export function StatusPill(props: {
  label: string;
  tone?: "primary" | "warning" | "danger" | "neutral";
}) {
  const mappedTone = () => {
    if (props.tone === "primary") return "positive" as const;
    if (props.tone === "warning") return "warning" as const;
    if (props.tone === "danger") return "negative" as const;
    return "neutral" as const;
  };
  return <UiStatusBadge label={props.label} tone={mappedTone()} />;
}

export function SelectPill(props: {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <UiChip
      label={props.label}
      variant="select"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      trailing={<AppIcon name="chevronDown" size={15} color={appTheme().colors.textSecondary} strokeWidth={2} />}
    />
  );
}

export function SearchBar(props: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  accessibilityLabel?: string;
}) {
  return (
    <UiSearchField
      value={props.value}
      placeholder={props.placeholder}
      onChange={props.onChange}
      accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
      clearAccessibilityLabel={t("common.clearSearch")}
      borderColor={appTheme().colors.separatorSubtle}
      leading={<AppIcon name="search" size={18} color={appTheme().colors.textSecondary} strokeWidth={1.9} />}
      clearIcon={<AppIcon name="x" size={16} color={appTheme().colors.textTertiary} strokeWidth={2} />}
    />
  );
}

export function SegmentedControl<T extends string>(props: {
  options: { id: T; label: string }[];
  selected: T;
  onSelect: (id: T) => void;
  accessibilityLabel?: string;
}) {
  return (
    <UiSegmentedControl
      accessibilityLabel={props.accessibilityLabel ?? (props.options.map((o) => o.label).join(" / ") || t("common.all"))}
      segments={props.options.map((o) => ({ key: o.id, label: o.label }))}
      selectedKey={props.selected}
      onChange={(k) => {
        hapticLight();
        props.onSelect(k as T);
      }}
    />
  );
}

export function SelectableChip(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
  removable?: boolean;
}) {
  return (
    <UiChip
      label={props.label}
      variant="selectable"
      selected={props.selected}
      selectedBorderColor={appTheme().colors.actionPrimary}
      selectedTextColor={appTheme().colors.actionPrimary}
      onPress={() => {
        hapticLight();
        props.onPress();
      }}
      trailing={
        props.removable ? (
          <AppIcon
            name="x"
            size={13}
            color={props.selected ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary}
            strokeWidth={2.2}
          />
        ) : undefined
      }
    />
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
  const hasTrailing = Boolean(props.value || props.trailing || props.navigation);
  const composedTrailing = hasTrailing ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
        {(tr) => tr()}
      </If>
    </View>
  ) : undefined;

  return (
    <UiListRow
      title={props.title}
      description={props.subtitle}
      leading={props.leading}
      trailing={composedTrailing}
      minHeight={isSettings ? 60 : 56}
      paddingHorizontal={14}
      paddingVertical={11}
      borderBottomColor={appTheme().colors.separatorSubtle}
      selected={props.selected}
      selectedBackgroundColor={appTheme().colors.actionPrimarySubtle}
      last={props.last}
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      onPress={
        props.onPress
          ? () => {
              hapticLight();
              props.onPress?.();
            }
          : undefined
      }
    />
  );
}

export function AppSwitchRow(props: {
  title: string;
  subtitle?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
  last?: boolean;
}) {
  return (
    <UiSwitchRow
      title={props.title}
      description={props.subtitle}
      checked={props.checked}
      disabled={props.disabled}
      last={props.last}
      borderBottomColor={appTheme().colors.separatorSubtle}
      onChange={(next) => {
        if (props.disabled) return;
        hapticLight();
        props.onChange(next);
      }}
    />
  );
}

// NSH renders Sheet as a separate Android Dialog; securing its Activity alone is insufficient.
// The non-sensitive placeholder anchors the owning window before private content is mounted.
function ProtectedSheetContent(props: { children: JSX.Element }) {
  const ready = signal(false);
  const failed = signal(false);
  const gate = createSecureSheetGate<ViewRef>({
    confirm: protectDialogOf,
    ready: () => ready.set(true),
    unavailable: () => failed.set(true),
    retry: (task) => {
      const timer = setTimeout(task, 50);
      return () => clearTimeout(timer);
    },
  });
  cleanup(() => gate.close());
  return (
    <View
      nativeID="fresnica-secure-dialog-body"
      ref={(node) => {
        if (!node) return;
        ready.set(false);
        failed.set(false);
        gate.open(node);
      }}
      style={{ gap: 14 }}
    >
      <If when={ready()} else={<If when={failed()}><Text>{t("privacy.dialogProtectionFailed")}</Text></If>}>
        {props.children}
      </If>
    </View>
  );
}

export function BottomSheet(props: {
  sensitive?: boolean;
  open: boolean;
  title: string;
  onClose: () => void;
  headerTrailing?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <UiModal
      visible={props.open}
      title={props.title}
      onRequestClose={props.onClose}
      closeAccessibilityLabel={t("common.dismiss")}
      headerTrailing={props.headerTrailing}
      closeIcon={<AppIcon name="x" size={18} color={appTheme().colors.textSecondary} strokeWidth={2} />}
    >
      <If when={props.open}>
        <If when={platform.os === "android" && (props.sensitive || screenCaptureProtectionEnabled())}
            else={props.children}>
          <ProtectedSheetContent>{props.children}</ProtectedSheetContent>
        </If>
      </If>
    </UiModal>
  );
}

export function AppDialog(props: {
  open: boolean;
  title: string;
  description?: string;
  role?: "dialog" | "alertdialog";
  actions?: JSX.Element;
  onClose: () => void;
  children?: JSX.Element;
}) {
  return (
    <UiDialog
      visible={props.open}
      title={props.title}
      description={props.description}
      role={props.role}
      actions={props.actions}
      closeAccessibilityLabel={t("common.dismiss")}
      closeIcon={<AppIcon name="x" size={18} color={appTheme().colors.textSecondary} strokeWidth={2} />}
      onRequestClose={props.onClose}
    >
      {props.children}
    </UiDialog>
  );
}

export function StatusToast(props: { message: string; onDismiss: () => void }) {
  return (
    <UiToast
      message={props.message}
      onDismiss={props.onDismiss}
      dismissAccessibilityLabel={t("common.dismissNotification")}
      surfaceColor={appTheme().colors.surfaceStrong}
      textColor={appTheme().colors.onSurfaceStrong}
      dismissIconColor={appTheme().colors.onSurfaceStrongMuted}
      dismissIcon={<AppIcon name="x" size={16} color={appTheme().colors.onSurfaceStrongMuted} strokeWidth={2} />}
    />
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

export function PublicAddressField(props: { address: string }) {
  return (
    <View style={{
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderWidth: 1,
      borderColor: appTheme().colors.separatorSubtle,
      borderRadius: 12,
      backgroundColor: appTheme().colors.surfaceMuted,
    }}>
      <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: appTheme().colors.textPrimary }}>
        {props.address}
      </Text>
      <CopyAddressButton address={props.address} />
    </View>
  );
}

export function ReviewDetails(props: {
  title: string;
  rows: { label: string; value: string; onInspect?: () => void }[];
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
          <If when={row().onInspect}
            else={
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
                <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary }}>{row().label}</Text>
                <Text style={{ fontSize: 13, color: appTheme().colors.textPrimary, fontWeight: "600", flexShrink: 1 }}>
                  {row().value}
                </Text>
              </View>
            }
          >
            <ListRow title={row().label} subtitle={row().value} navigation onPress={() => row().onInspect?.()} />
          </If>
        )}
      </Each>
    </GroupedCard>
  );
}

export function TransactionResult(props: {
  title: string;
  hash?: string;
  account?: string;
  status?: "uncertain";
  uncertainDescription?: string;
  subtitle?: string;
  summary?: string;
  ledger?: number;
  network?: string;
  onDone: () => void;
}) {
  const resolve=createResultResolver();
  const outcome=()=>props.status==="uncertain"
    ? resolve(submissionJournalRows(),props.network,props.account,props.hash) : undefined;
  const pending=()=>props.status==="uncertain" && !outcome();
  const rejected=()=>outcome()?.state==="rejected";
  const ledger=()=>outcome()?.ledger??props.ledger;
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
          <AppIcon name={pending()?"clock":rejected()?"circleAlert":"check"} size={24} color={appTheme().colors.primary} strokeWidth={2.4} />
        </View>
        <Text style={{ fontSize: 18, fontWeight: "700", color: appTheme().colors.textPrimary }}>
          {pending()?t("send.result.uncertain.title"):rejected()?t("activity.detail.status.rejected"):outcome()?t("activity.detail.status.successful"):props.title}
        </Text>
        <If when={props.subtitle ?? props.summary}>
          {(sub) => (
            <Text style={{ fontSize: 13, color: appTheme().colors.textSecondary, textAlign: "center" }}>
              {sub()}
            </Text>
          )}
        </If>
        <If when={pending()}>
          <Text style={{fontSize:13,color:appTheme().colors.textSecondary,textAlign:"center"}}>
            {props.uncertainDescription??t("swap.result.description.uncertain")}
          </Text>
        </If>
        <If when={pending()&&props.network}>
          <Text style={{fontSize:12,color:appTheme().colors.textTertiary}}>{props.network}</Text>
        </If>
        <If when={ledger() !== undefined}>
          <Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>
            {`Ledger ${ledger()}${props.network ? ` · ${props.network}` : ""}`}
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
    <UiStateView
      title={props.title}
      description={props.message}
      tone="empty"
      icon={
        props.icon ? (
          <AppIcon name={props.icon} size={24} color={appTheme().colors.textTertiary} strokeWidth={1.8} />
        ) : undefined
      }
    />
  );
}

export function FieldInput(props: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  masked?: boolean;
  disabled?: boolean;
  labelAction?: JSX.Element;
}) {
  const revealed = signal(false);
  return (
    <UiField
      label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      masked={Boolean(props.masked) && !revealed()}
      onChange={(v) => {
        if (props.disabled) return;
        props.onChange(v);
      }}
      labelTrailing={
        props.masked || props.labelAction ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <If when={props.labelAction}>{(action) => action()}</If>
            <If when={props.masked}>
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
        ) : undefined
      }
    />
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

export { Divider, InlineMessage, Progress, Screen, Skeleton, Typography };
export { FresnicaCard as Card, FresnicaButton as PrimaryButton };
