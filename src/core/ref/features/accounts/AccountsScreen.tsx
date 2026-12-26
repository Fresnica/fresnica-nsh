// Minimal NSH adaptation of ref-mobile src/features/accounts/AccountsScreen.tsx
// Host differences only: nsh signal + refHostAdapter/refAccountHostPrimitives imports.
import { View, signal } from "nsh";

import type { AccountMoveDirection } from "../../capabilities/account/accountOrder";
import { isAccountReadOnly } from "../../capabilities/account/isAccountReadOnly";
import type { AccountRecord } from "../../capabilities/account/types";
import { AppIcon } from "../../../../ui/icons";
import {
  AccountAvatarImage,
  CenteredPageHeader,
  Pressable,
  RefAccountAvatar,
  RefAccountIdentity,
  Screen,
  ScrollView,
  RefText as Text,
} from "../../../../ui/refAccountHostPrimitives";
import {
  AccessibilityInfo,
  useLocalization,
  useThemedStyles,
} from "../../../../ui/refHostAdapter";
import { findReviewValueCollisions } from "../../reviewValueCollisions";
import { CopyAddressButton } from "./CopyAddressButton";
import { PendingBackupBadge } from "./PendingBackupBadge";
import { createStyles } from "./styles";

export type AccountsScreenProps = Readonly<{
  accounts: readonly AccountRecord[];
  active?: boolean;
  deferredBackupAccountIds?: readonly string[];
  pendingBackup?: Readonly<{ accountId: string; onOpen: () => void }>;
  isWatchOnlyAccount: (accountId: string) => boolean;
  onAddAccount: () => void;
  onOpenAccount: (accountId: string) => void;
  onMoveAccount: (accountId: string, direction: AccountMoveDirection) => void | Promise<void>;
  copyPublicText: (text: string) => Promise<void>;
  onBack: () => void;
}>;

export function AccountsScreen(props: AccountsScreenProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const movingAccountId = signal<string | undefined>(undefined);
  const moveError = signal(false);
  const sorting = signal(false);
  const isActive = () => props.active ?? true;

  const rows = () =>
    props.accounts.map((account) => ({
      account,
      isReadOnly: isAccountReadOnly(account.identityKind, !props.isWatchOnlyAccount(account.id)),
      deferredBackup: props.deferredBackupAccountIds?.includes(account.id) ?? false,
      backupAction:
        props.pendingBackup?.accountId === account.id ? props.pendingBackup.onOpen : undefined,
    }));
  const collisions = () => findReviewValueCollisions(props.accounts.map((account) => account.address));

  const reorder = async (accountId: string, direction: AccountMoveDirection) => {
    if (movingAccountId() !== undefined) return;
    movingAccountId.set(accountId);
    moveError.set(false);
    try {
      await props.onMoveAccount(accountId, direction);
    } catch {
      moveError.set(true);
      AccessibilityInfo.announceForAccessibility(t("accounts.sort.error"));
    } finally {
      movingAccountId.set(undefined);
    }
  };

  return (
    <Screen scrollable={false} contentInset="none">
      <CenteredPageHeader
        compact
        title={t("settings.accounts")}
        backLabel={t("common.back")}
        onBack={props.onBack}
        actions={[
          ...(props.accounts.length > 1
            ? [
                {
                  label: t(sorting() ? "accounts.sort.done" : "accounts.sort.open"),
                  icon: <AppIcon name={sorting() ? "check" : "arrowLeftRight"} size={20} />,
                  expanded: sorting(),
                  onPress: () => {
                    sorting.set(!sorting());
                    moveError.set(false);
                  },
                },
              ]
            : []),
          {
            label: t("accounts.add.title"),
            icon: <AppIcon name="plus" size={20} />,
            onPress: props.onAddAccount,
          },
        ]}
      />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <If when={moveError()}>
          <Text style={styles.sortError}>{t("accounts.sort.error")}</Text>
        </If>
        <Each of={rows()} key={(r) => r.account.id}>
          {(row, index) => {
            const account = () => row().account;
            const fullAddress = () => collisions().has(account().address);
            const kind = () =>
              account().identityKind === "contract" ? t("accounts.select.kind.contract") : undefined;
            const access = () => (row().isReadOnly ? t("accounts.access.readOnly") : undefined);
            const identity = () =>
              row().backupAction || row().deferredBackup
                ? t("accounts.backup.unverified")
                : kind() ?? access() ?? t("accounts.select.kind.classic");
            const hidden = () => (account().hidden ? t("accounts.hidden") : undefined);
            const testnet = () =>
              account().networkId === "stellar-testnet"
                ? t("networkManage.name.stellar-testnet")
                : undefined;
            const label = () => account().label || t("accounts.defaultLabel");
            const moveUpDisabled = () => movingAccountId() !== undefined || index() === 0;
            const moveDownDisabled = () =>
              movingAccountId() !== undefined || index() === props.accounts.length - 1;
            return (
              <View style={styles.accountGroup}>
                <View style={{ ...styles.accountCard, ...(account().hidden ? styles.accountCardHidden : {}) }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={[
                      label(),
                      identity(),
                      kind() && !row().backupAction ? access() : undefined,
                      hidden(),
                      account().address,
                      testnet(),
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    accessibilityHint={row().backupAction ? t("accounts.backup.complete") : undefined}
                    disabled={!!row().backupAction && !isActive()}
                    onPress={row().backupAction ?? (() => props.onOpenAccount(account().id))}
                    style={styles.accountHeading}
                  >
                    <RefAccountIdentity
                      address={account().address}
                      avatar={
                        row().backupAction ? (
                          <AccountAvatarImage seed={account().address} size={38} />
                        ) : (
                          <RefAccountAvatar
                            address={account().address}
                            active={isActive() && !account().hidden}
                            size={38}
                          />
                        )
                      }
                      fullAddress={fullAddress()}
                      name={label()}
                      nameAccessory={
                        <View style={styles.badges}>
                          <If
                            when={row().backupAction || row().deferredBackup}
                            else={
                              <View style={styles.accessBadge}>
                                <Text style={styles.accessBadgeText}>{identity()}</Text>
                              </View>
                            }
                          >
                            <PendingBackupBadge />
                          </If>
                          <If when={!row().backupAction && kind() && access()}>
                            <View style={styles.accessBadge}>
                              <Text style={styles.accessBadgeText}>{access()!}</Text>
                            </View>
                          </If>
                          <If when={hidden()}>
                            {(h) => (
                              <View style={styles.hiddenBadge}>
                                <Text style={styles.hiddenBadgeText}>{h()}</Text>
                              </View>
                            )}
                          </If>
                        </View>
                      }
                      supportingText={testnet()}
                    />
                    <AppIcon name="chevronRight" size={17} color={styles.accountChevron.color as string} />
                  </Pressable>
                  <If when={!row().backupAction}>
                    <CopyAddressButton
                      address={account().address}
                      iconOnly
                      copyPublicText={props.copyPublicText}
                    />
                  </If>
                </View>
                <If when={sorting() && !row().backupAction}>
                  <View style={styles.sortControls}>
                    <Pressable
                      accessibilityLabel={t("accounts.sort.moveUp")}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: moveUpDisabled() }}
                      disabled={moveUpDisabled()}
                      onPress={() => reorder(account().id, "up")}
                      style={[
                        styles.sortButton,
                        moveUpDisabled() ? styles.sortButtonDisabled : undefined,
                      ]}
                    >
                      <Text
                        style={{
                          ...styles.sortButtonText,
                          ...(moveUpDisabled() ? styles.sortButtonTextDisabled : {}),
                        }}
                      >
                        {t("accounts.sort.moveUp")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityLabel={t("accounts.sort.moveDown")}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: moveDownDisabled() }}
                      disabled={moveDownDisabled()}
                      onPress={() => reorder(account().id, "down")}
                      style={[
                        styles.sortButton,
                        moveDownDisabled() ? styles.sortButtonDisabled : undefined,
                      ]}
                    >
                      <Text
                        style={{
                          ...styles.sortButtonText,
                          ...(moveDownDisabled() ? styles.sortButtonTextDisabled : {}),
                        }}
                      >
                        {t("accounts.sort.moveDown")}
                      </Text>
                    </Pressable>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </ScrollView>
    </Screen>
  );
}
