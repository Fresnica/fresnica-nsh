import { Scroll, Text, View, signal } from "nsh";
import { Button } from "nsh/base";
import {
  ACCOUNT_PICKER_AVATAR_SIZE,
  createStyles,
} from "../../core/ref/features/accounts/AccountPickerSheet.styles";
import { PendingBackupBadge } from "../../core/ref/features/accounts/PendingBackupBadge";
import { isAccountReadOnly } from "../../core/ref/capabilities/account/isAccountReadOnly";
import { discreetAccountLabel } from "../../core/ref/discreetAccountLabel";
import { formatPublicAddress } from "../../core/ref/formatPublicAddress";
import { findReviewValueCollisions } from "../../core/ref/reviewValueCollisions";
import { AccountAvatar, BottomSheet, IconButton } from "../../ui/components";
import { AppIcon } from "../../ui/icons";
import { useAppTheme, useLocalization, useThemedStyles } from "../../ui/refHostAdapter";
import type { WalletSummary } from "../../types";

export type AccountPickerSheetProps = Readonly<{
  open: boolean;
  wallets: readonly WalletSummary[];
  selectedWalletName?: string;
  hideAddresses: boolean;
  isBackupPending: (w: WalletSummary) => boolean;
  displayName: (w: WalletSummary) => string;
  onToggleAddresses: () => void;
  onAddAccount: () => void;
  onSelectWallet: (w: WalletSummary) => void | Promise<void>;
  onClose: () => void;
}>;

/**
 * Pure helper computing display collision sets for both abbreviated addresses
 * (via verbatim `findReviewValueCollisions`) and duplicate account labels.
 */
export function computeAccountDisplayDisambiguation(
  wallets: readonly Pick<WalletSummary, "address">[],
  labels: readonly string[],
): Readonly<{ addressCollisions: ReadonlySet<string>; duplicateLabels: ReadonlySet<string> }> {
  const addressCollisions = findReviewValueCollisions(wallets.map((w) => w.address));
  const counts = new Map<string, number>();
  for (const label of labels) {
    const key = label.trim();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const duplicateLabels = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) duplicateLabels.add(key);
  }
  return { addressCollisions, duplicateLabels };
}

export function AccountPickerSheet(props: AccountPickerSheetProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const theme = useAppTheme();
  const selecting = signal(false);
  const selectError = signal(false);

  const labels = () =>
    props.wallets.map((w, idx) =>
      props.hideAddresses
        ? discreetAccountLabel({ label: props.displayName(w), address: w.address }) ??
          t("home.privacy.numberedAccount", { index: idx + 1 })
        : props.displayName(w) || t("home.privacy.numberedAccount", { index: idx + 1 }),
    );

  const disambiguation = () =>
    props.hideAddresses
      ? null
      : computeAccountDisplayDisambiguation(props.wallets, labels());

  const handleSelect = async (w: WalletSummary) => {
    if (selecting()) return;
    selecting.set(true);
    selectError.set(false);
    try {
      await props.onSelectWallet(w);
      props.onClose();
    } catch {
      selectError.set(true);
    } finally {
      selecting.set(false);
    }
  };

  return (
    <BottomSheet
      open={props.open}
      title={t("home.selectWallet")}
      onClose={() => {
        if (!selecting()) {
          selectError.set(false);
          props.onClose();
        }
      }}
      headerTrailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <IconButton
            icon={props.hideAddresses ? "eyeOff" : "eye"}
            size={18}
            color={props.hideAddresses ? theme.colors.actionPrimary : theme.colors.textSecondary}
            accessibilityLabel={t(props.hideAddresses ? "accounts.select.showAddresses" : "settings.privacy.discreetHome")}
            disabled={selecting()}
            onPress={props.onToggleAddresses}
          />
          <IconButton
            icon="plus"
            size={18}
            color={theme.colors.textPrimary}
            accessibilityLabel={t("home.addWallet")}
            disabled={selecting()}
            onPress={() => {
              if (selecting()) return;
              props.onClose();
              props.onAddAccount();
            }}
          />
        </View>
      }
    >
      <Scroll style={styles.scroll}>
        <View style={styles.content}>
          <Each of={props.wallets} key={(w) => `${w.network}:${w.name}:${w.address}`}>
            {(w, idx) => {
              const label = () => labels()[idx()] ?? props.displayName(w());
              const identityKind = () => (w().address.startsWith("C") ? "contract" : "classic");
              const readOnly = () => isAccountReadOnly(identityKind(), Boolean(w().protected));
              const readOnlyLabel = () => (readOnly() ? t("accounts.access.readOnly") : undefined);
              const kindLabel = () => (identityKind() === "contract" ? t("accounts.select.kind.contract") : undefined);
              const backupUnverified = () => props.isBackupPending(w());
              const selected = () => w().name === props.selectedWalletName;
              const fullAddress = () => {
                const d = disambiguation();
                if (!d) return false;
                return d.addressCollisions.has(w().address) || d.duplicateLabels.has(label().trim());
              };
              const a11yLabel = () =>
                [
                  label(),
                  kindLabel(),
                  readOnlyLabel(),
                  backupUnverified() ? t("accounts.backup.unverified") : undefined,
                  !props.hideAddresses && label() !== w().address ? w().address : undefined,
                ]
                  .filter(Boolean)
                  .join(", ");

              return (
                <Button
                  accessibilityLabel={a11yLabel()}
                  accessibilityState={{ disabled: selecting(), selected: selected() }}
                  disabled={selecting()}
                  onPress={() => { void handleSelect(w()); }}
                  style={[styles.row, selecting() ? styles.rowDisabled : undefined]}
                >
                  <If when={idx() < props.wallets.length - 1}>
                    <View style={styles.divider} />
                  </If>
                  <AccountAvatar
                    address={w().address}
                    active={props.open && !backupUnverified()}
                    size={ACCOUNT_PICKER_AVATAR_SIZE}
                  />
                  <View style={styles.identity}>
                    <View style={styles.nameRow}>
                      <Text style={styles.label}>{label()}</Text>
                      <If when={kindLabel()}>{(k) => <Text style={styles.kind}>{k()}</Text>}</If>
                      <If when={readOnlyLabel()}>{(r) => <Text style={styles.kind}>{r()}</Text>}</If>
                      <If when={backupUnverified()}>
                        <PendingBackupBadge />
                      </If>
                    </View>
                    <If when={!props.hideAddresses}>
                      <Text style={styles.address}>
                        {fullAddress() ? w().address : formatPublicAddress(w().address)}
                      </Text>
                    </If>
                  </View>
                  <View style={styles.checkSlot}>
                    <If when={selected()}>
                      <AppIcon name="check" size={20} color={theme.colors.actionPrimary} strokeWidth={2.4} />
                    </If>
                  </View>
                </Button>
              );
            }}
          </Each>
          <If when={selectError()}>
            <Text style={styles.error}>{t("accounts.select.error")}</Text>
          </If>
        </View>
      </Scroll>
    </BottomSheet>
  );
}
