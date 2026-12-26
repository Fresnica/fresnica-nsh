// Minimal NSH adaptation of ref-mobile src/features/accounts/AccountPickerSheet.tsx
// Host differences only: nsh signal/effect + refHostAdapter/refAccountHostPrimitives imports.
import { View, effect, signal } from "nsh";

import { orderAccounts } from "../../capabilities/account/accountOrder";
import { isAccountReadOnly } from "../../capabilities/account/isAccountReadOnly";
import type { AccountRecord } from "../../capabilities/account/types";
import { AppIcon } from "../../../../ui/icons";
import {
  AccountAvatarImage,
  Pressable,
  RefAccountAvatar,
  RefBottomSheet,
  ScrollView,
  type BottomSheetHeaderAction,
  RefText as Text,
} from "../../../../ui/refAccountHostPrimitives";
import {
  AccessibilityInfo,
  useLocalization,
  useThemedStyles,
} from "../../../../ui/refHostAdapter";
import { discreetAccountLabel } from "../../discreetAccountLabel";
import { formatPublicAddress } from "../../formatPublicAddress";
import { findReviewValueCollisions } from "../../reviewValueCollisions";
import { ACCOUNT_PICKER_AVATAR_SIZE, createStyles } from "./AccountPickerSheet.styles";
import { PendingBackupBadge } from "./PendingBackupBadge";

export type AccountPickerSheetProps = Readonly<{
  accounts: readonly AccountRecord[];
  pendingBackupAccount?: AccountRecord;
  deferredBackupAccountIds?: readonly string[];
  selectedAccountId: string;
  visible: boolean;
  active?: boolean;
  hideAddresses?: boolean;
  onToggleAddresses?: () => void;
  isWatchOnlyAccount: (accountId: string) => boolean;
  onAddAccount?: () => void;
  onRequestClose: () => void;
  onSelectAccount: (accountId: string) => void | Promise<void>;
}>;

export function AccountPickerSheet(props: AccountPickerSheetProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const status = signal<"idle" | "selecting" | "error">("idle");
  let closingOrSelecting = false;
  const selecting = () => status() === "selecting";
  const isActive = () => props.active ?? true;
  const hideAddresses = () => props.hideAddresses ?? false;

  let presentation = { visible: props.visible, active: isActive(), epoch: 0 };
  const syncPresentation = () => {
    const a = isActive();
    if (presentation.visible !== props.visible || presentation.active !== a) {
      presentation = { visible: props.visible, active: a, epoch: presentation.epoch + 1 };
    }
    return presentation.epoch;
  };

  effect(() => {
    const vis = props.visible;
    syncPresentation();
    if (!vis) {
      closingOrSelecting = false;
      status.set("idle");
    }
  });

  const close = () => {
    if (!props.visible || closingOrSelecting) return false;
    closingOrSelecting = true;
    props.onRequestClose();
    return true;
  };

  const select = async (accountId: string) => {
    if (!props.visible || !isActive() || closingOrSelecting) return;
    closingOrSelecting = true;
    status.set("selecting");
    try {
      await props.onSelectAccount(accountId);
      props.onRequestClose();
    } catch {
      closingOrSelecting = false;
      status.set("error");
      AccessibilityInfo.announceForAccessibility(t("accounts.select.error"));
    }
  };

  // Saved accounts retain their pending backup badge in the ordered list without duplicating.
  const displayedAccounts = () =>
    props.pendingBackupAccount &&
    !props.pendingBackupAccount.hidden &&
    !props.accounts.some((account) => account.id === props.pendingBackupAccount!.id)
      ? orderAccounts([...props.accounts, props.pendingBackupAccount])
      : props.accounts;

  const collisions = () =>
    props.visible && !hideAddresses()
      ? findReviewValueCollisions(displayedAccounts().map((account) => account.address))
      : undefined;

  const headerActions = (): BottomSheetHeaderAction[] => {
    const out: BottomSheetHeaderAction[] = [];
    const presentedEpoch = syncPresentation();
    if (props.onToggleAddresses) {
      const toggle = props.onToggleAddresses;
      out.push({
        id: "account-address-privacy",
        icon: hideAddresses() ? "eyeOff" : "eye",
        label: t(hideAddresses() ? "accounts.select.showAddresses" : "settings.privacy.discreetHome"),
        disabled: !props.visible || !isActive() || selecting(),
        selected: hideAddresses(),
        onPress: () => {
          if (props.visible && isActive() && presentation.epoch === presentedEpoch && !closingOrSelecting) {
            toggle();
          }
        },
      });
    }
    if (props.onAddAccount) {
      const add = props.onAddAccount;
      out.push({
        icon: "plus",
        label: t("accounts.add.title"),
        disabled: selecting(),
        onPress: () => {
          if (close()) add();
        },
      });
    }
    return out;
  };

  return (
    <RefBottomSheet
      animateUserClose
      variant="content"
      title={t("accounts.select.title")}
      closeDisabled={selecting()}
      closeLabel={t("common.close")}
      onClose={close}
      visible={props.visible}
      headerActions={headerActions()}
    >
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <View>
          <If when={props.visible}>
            <Each of={displayedAccounts()} key={(account) => account.id}>
              {(account, idx) => {
                const pending = () => props.pendingBackupAccount?.id === account().id;
                const backupUnverified = () =>
                  pending() || (props.deferredBackupAccountIds?.includes(account().id) ?? false);
                const selected = () => !pending() && account().id === props.selectedAccountId;
                const disabled = () => !isActive() || selecting();
                const label = () =>
                  hideAddresses()
                    ? discreetAccountLabel(account()) ??
                      t("home.privacy.numberedAccount", { index: idx() + 1 })
                    : account().label || t("home.privacy.numberedAccount", { index: idx() + 1 });
                const fullAddress = () => collisions()?.has(account().address) === true;
                const readOnlyLabel = () =>
                  !pending() && isAccountReadOnly(account().identityKind, !props.isWatchOnlyAccount(account().id))
                    ? t("accounts.access.readOnly")
                    : undefined;
                const kind = () =>
                  !pending() && account().identityKind === "contract"
                    ? t("accounts.select.kind.contract")
                    : undefined;
                return (
                  <Pressable
                    accessibilityLabel={[
                      label(),
                      kind(),
                      readOnlyLabel(),
                      backupUnverified() ? t("accounts.backup.unverified") : undefined,
                      !hideAddresses() && label() !== account().address && account().address,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    accessibilityRole="radio"
                    accessibilityState={{ disabled: disabled(), selected: selected() }}
                    disabled={disabled()}
                    onPress={() => select(account().id)}
                    style={[styles.row, selecting() ? styles.rowDisabled : undefined]}
                  >
                    <If when={idx() < displayedAccounts().length - 1}>
                      <View accessible={false} style={styles.divider} />
                    </If>
                    <If
                      when={pending()}
                      else={
                        <RefAccountAvatar
                          address={account().address}
                          active={isActive() && props.visible}
                          size={ACCOUNT_PICKER_AVATAR_SIZE}
                        />
                      }
                    >
                      <AccountAvatarImage seed={account().address} size={ACCOUNT_PICKER_AVATAR_SIZE} />
                    </If>
                    <View style={styles.identity}>
                      <View style={styles.nameRow}>
                        <Text numberOfLines={2} style={styles.label}>
                          {label()}
                        </Text>
                        <If when={kind()}>{(k) => <Text style={styles.kind}>{k()}</Text>}</If>
                        <If when={readOnlyLabel()}>{(r) => <Text style={styles.kind}>{r()}</Text>}</If>
                        <If when={backupUnverified()}>
                          <PendingBackupBadge />
                        </If>
                      </View>
                      <If when={!hideAddresses()}>
                        <Text numberOfLines={fullAddress() ? undefined : 1} style={styles.address}>
                          {fullAddress() ? account().address : formatPublicAddress(account().address)}
                        </Text>
                      </If>
                    </View>
                    <View style={styles.checkSlot}>
                      <If when={selected()}>
                        <AppIcon name="check" size={20} />
                      </If>
                    </View>
                  </Pressable>
                );
              }}
            </Each>
          </If>
        </View>
        <If when={status() === "error"}>
          <Text style={styles.error}>{t("accounts.select.error")}</Text>
        </If>
      </ScrollView>
    </RefBottomSheet>
  );
}
