// Minimal NSH adaptation of ref-mobile src/features/accounts/CopyAddressButton.tsx
// Host differences only: nsh signal/cleanup + refHostAdapter/refAccountHostPrimitives imports.
import { View, cleanup, signal, type TextStyle } from "nsh";

import { AppIcon } from "../../../../ui/icons";
import {
  Pressable,
  SmallCopy,
  TransactionDetailAction,
  RefText as Text,
} from "../../../../ui/refAccountHostPrimitives";
import {
  AccessibilityInfo,
  Platform,
  triggerFeedback,
  useAppTheme,
  useLocalization,
  useThemedStyles,
} from "../../../../ui/refHostAdapter";
import { formatPublicAddress, formatPublicIdentifier } from "../../formatPublicAddress";
import { createStyles } from "./styles";

export type CopyAddressKind = "address" | "transaction-hash" | "order-id";
export type CopyAddressStatus = "idle" | "copying" | "copied" | "error";

export type CopyAddressButtonProps = Readonly<{
  address: string;
  copyPublicText: (text: string) => Promise<void>;
  numberOfLines?: number;
  addressStyle?: TextStyle;
  fullHash?: boolean;
  kind?: CopyAddressKind;
  appearance?: "interface-flow";
  buttonOnly?: boolean;
  iconOnly?: boolean;
  onStatusChange?: (status: CopyAddressStatus) => void;
}>;

export function CopyAddressButton(props: CopyAddressButtonProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const theme = useAppTheme();
  const kind = () => props.kind ?? "address";
  const numberOfLines = () => props.numberOfLines ?? 1;
  const fullHash = () => props.fullHash ?? false;
  const isHash = () => kind() === "transaction-hash";
  const interfaceFlow = () => props.appearance === "interface-flow";
  const showFullHash = () => isHash() && fullHash();
  const compact = () => kind() === "address" && numberOfLines() === 1;
  const display = () =>
    isHash() && !showFullHash()
      ? formatPublicIdentifier(props.address)
      : compact()
        ? formatPublicAddress(props.address)
        : props.address;

  const status = signal<CopyAddressStatus>("idle");
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });

  const setNextStatus = (next: CopyAddressStatus) => {
    status.set(next);
    props.onStatusChange?.(next);
  };

  const copyKey = () =>
    isHash()
      ? "activity.detail.hashCopy"
      : kind() === "order-id"
        ? "market.copyOrderId"
        : "accounts.copy";
  const messageFor = (result: "copied" | "error") =>
    t(result === "copied" ? `${copyKey()}.success` : `${copyKey()}.error`);

  const copy = async () => {
    if (status() === "copying") return;
    triggerFeedback();
    setNextStatus("copying");
    let result: "copied" | "error" = "copied";
    try {
      await props.copyPublicText(props.address);
    } catch {
      result = "error";
    }
    if (!mounted) return;
    setNextStatus(result);
    // Android announces the visible live region; iOS (or iconOnly) needs an explicit announcement.
    if (Platform.OS === "ios" || props.iconOnly) {
      AccessibilityInfo.announceForAccessibility(messageFor(result));
    }
  };

  if (props.iconOnly) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(`${copyKey()}.action`)}
        accessibilityHint={
          status() === "copied" || status() === "error"
            ? messageFor(status() as "copied" | "error")
            : undefined
        }
        accessibilityState={{ disabled: status() === "copying", busy: status() === "copying" }}
        disabled={status() === "copying"}
        onPress={copy}
        style={[styles.copyButton, styles.copyButtonFlow]}
      >
        <AppIcon
          name={status() === "copied" ? "check" : status() === "error" ? "circleAlert" : "copy"}
          size={18}
          color={status() === "error" ? theme.colors.negativeStrong : theme.colors.textSecondary}
        />
      </Pressable>
    );
  }

  if (props.buttonOnly) {
    return (
      <View style={styles.copyBlock}>
        <TransactionDetailAction
          label={t(status() === "copied" ? "swap.result.copiedHash" : "activity.detail.hashCopy.action")}
          disabled={status() === "copying"}
          busy={status() === "copying"}
          onPress={copy}
        />
        <If when={status() === "error"}>
          <Text accessibilityLiveRegion="polite" style={{ ...styles.copyFeedback, ...styles.copyError }}>
            {messageFor("error")}
          </Text>
        </If>
      </View>
    );
  }

  return (
    <View style={styles.copyBlock}>
      <View
        style={{
          ...styles.copyAddressRow,
          ...(showFullHash()
            ? styles.copyAddressRowSpread
            : isHash()
              ? styles.copyAddressRowEnd
              : {}),
          ...(interfaceFlow() ? styles.copyAddressRowFlow : {}),
        }}
      >
        <Text
          numberOfLines={showFullHash() ? undefined : numberOfLines()}
          accessibilityLabel={display() === props.address ? undefined : props.address}
          selectable={showFullHash() || (!isHash() && !compact())}
          style={{
            ...styles.address,
            ...styles.copyAddressText,
            flexShrink: 1,
            ...(interfaceFlow() ? styles.copyAddressTextFlow : {}),
            ...(props.addressStyle ?? {}),
          }}
        >
          {display()}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(`${copyKey()}.action`)}
          accessibilityState={{ disabled: status() === "copying", busy: status() === "copying" }}
          disabled={status() === "copying"}
          onPress={copy}
          style={[styles.copyButton, interfaceFlow() && styles.copyButtonFlow]}
        >
          <If
            when={status() === "copied"}
            else={
              <If
                when={status() === "error"}
                else={<SmallCopy size={interfaceFlow() ? 18 : 16} color={theme.colors.textSecondary} />}
              >
                <AppIcon name="circleAlert" size={interfaceFlow() ? 18 : 16} color={theme.colors.negativeStrong} />
              </If>
            }
          >
            <AppIcon name="check" size={interfaceFlow() ? 18 : 16} color={theme.colors.actionPrimary} />
          </If>
        </Pressable>
      </View>
      <If when={status() === "copied" || status() === "error"}>
        <Text
          accessibilityLiveRegion="polite"
          style={{
            ...styles.copyFeedback,
            ...(status() === "error" ? styles.copyError : {}),
          }}
        >
          {messageFor(status() === "error" ? "error" : "copied")}
        </Text>
      </If>
    </View>
  );
}
