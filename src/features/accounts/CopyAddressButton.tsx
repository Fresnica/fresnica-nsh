import { Clipboard, Text, View, cleanup, signal } from "nsh";
import { Button } from "nsh/base";
import type { StyleProp, TextStyle } from "nsh";
import { createStyles } from "../../core/ref/features/accounts/styles";
import { formatPublicAddress, formatPublicIdentifier } from "../../core/ref/formatPublicAddress";
import { AppIcon } from "../../ui/icons";
import { useAppTheme, useLocalization, useThemedStyles } from "../../ui/refHostAdapter";

export type CopyAddressKind = "address" | "transaction-hash" | "order-id";
export type CopyAddressStatus = "idle" | "copying" | "copied" | "error";

export type CopyAddressButtonProps = Readonly<{
  address: string;
  copyPublicText?: (text: string) => Promise<void>;
  numberOfLines?: number;
  addressStyle?: StyleProp<TextStyle>;
  fullHash?: boolean;
  kind?: CopyAddressKind;
  appearance?: "interface-flow";
  buttonOnly?: boolean;
  iconOnly?: boolean;
  label?: string;
  onStatusChange?: (status: CopyAddressStatus) => void;
}>;

export function CopyAddressButton(props: CopyAddressButtonProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const theme = useAppTheme();
  const status = signal<CopyAddressStatus>("idle");
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });

  const kind = (): CopyAddressKind => props.kind ?? "address";
  const isHash = () => kind() === "transaction-hash";
  const showFullHash = () => isHash() && Boolean(props.fullHash);
  const numberOfLines = () => props.numberOfLines ?? 1;
  const compact = () => kind() === "address" && numberOfLines() === 1;
  const interfaceFlow = () => props.appearance === "interface-flow";

  const display = () => {
    if (isHash() && !showFullHash()) return formatPublicIdentifier(props.address);
    if (compact()) return formatPublicAddress(props.address);
    return props.address;
  };

  const copyKey = () =>
    isHash() ? "activity.detail.hashCopy" : kind() === "order-id" ? "market.copyOrderId" : "accounts.copy";

  const message = (s: "copied" | "error") => t(`${copyKey()}.${s === "copied" ? "success" : "error"}`);
  const actionLabel = () => props.label ?? t(`${copyKey()}.action`);

  const setStatus = (next: CopyAddressStatus) => {
    status.set(next);
    props.onStatusChange?.(next);
  };

  const copy = async () => {
    if (status() === "copying") return;
    setStatus("copying");
    let result: "copied" | "error" = "copied";
    try {
      if (props.copyPublicText) {
        await props.copyPublicText(props.address);
      } else {
        await Clipboard.writeText(props.address);
      }
    } catch {
      result = "error";
    }
    if (!mounted) return;
    setStatus(result);
  };

  if (props.iconOnly) {
    return (
      <Button
        accessibilityLabel={actionLabel()}
        accessibilityHint={status() === "copied" || status() === "error" ? message(status() as "copied" | "error") : undefined}
        accessibilityState={{ disabled: status() === "copying", busy: status() === "copying" }}
        disabled={status() === "copying"}
        onPress={() => { void copy(); }}
        style={[styles.copyButton, styles.copyButtonFlow]}
      >
        <AppIcon
          name={status() === "copied" ? "check" : status() === "error" ? "circleAlert" : "copy"}
          size={18}
          color={status() === "error" ? theme.colors.negativeStrong : theme.colors.textSecondary}
          strokeWidth={1.85}
        />
      </Button>
    );
  }

  if (props.buttonOnly) {
    return (
      <View style={styles.copyBlock}>
        <Button
            accessibilityLabel={t(status() === "copied" ? "swap.result.copiedHash" : "activity.detail.hashCopy.action")}
          accessibilityState={{ disabled: status() === "copying", busy: status() === "copying" }}
          disabled={status() === "copying"}
          onPress={() => { void copy(); }}
          style={[styles.sortButton, status() === "copying" ? styles.sortButtonDisabled : undefined]}
        >
          <Text style={styles.sortButtonText}>
            {t(status() === "copied" ? "swap.result.copiedHash" : "activity.detail.hashCopy.action")}
          </Text>
        </Button>
        <If when={status() === "error"}>
          <Text style={[styles.copyFeedback, styles.copyError]}>{message("error")}</Text>
        </If>
      </View>
    );
  }

  return (
    <View style={styles.copyBlock}>
      <View
        style={[
          styles.copyAddressRow,
          showFullHash() ? styles.copyAddressRowSpread : isHash() ? styles.copyAddressRowEnd : undefined,
          interfaceFlow() ? styles.copyAddressRowFlow : undefined,
        ]}
      >
        <Text
          accessibilityLabel={display() === props.address ? undefined : props.address}
          style={[
            styles.address,
            styles.copyAddressText,
            interfaceFlow() ? styles.copyAddressTextFlow : undefined,
            props.addressStyle,
          ]}
        >
          {display()}
        </Text>
        <Button
            accessibilityLabel={actionLabel()}
          accessibilityState={{ disabled: status() === "copying", busy: status() === "copying" }}
          disabled={status() === "copying"}
          onPress={() => { void copy(); }}
          style={[styles.copyButton, interfaceFlow() ? styles.copyButtonFlow : undefined]}
        >
          <AppIcon
            name={status() === "copied" ? "check" : status() === "error" ? "circleAlert" : "copy"}
            size={18}
            color={status() === "error" ? theme.colors.negativeStrong : theme.colors.textSecondary}
            strokeWidth={1.85}
          />
        </Button>
      </View>
      <If when={status() === "copied" || status() === "error"}>
        <Text
          style={[
            styles.copyFeedback,
            isHash() && !showFullHash() ? styles.copyFeedbackEnd : undefined,
            status() === "error" ? styles.copyError : undefined,
          ]}
        >
          {message(status() as "copied" | "error")}
        </Text>
      </If>
    </View>
  );
}
