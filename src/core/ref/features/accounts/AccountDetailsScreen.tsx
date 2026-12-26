import type { JSX } from "nsh/types";
// Minimal NSH adaptation of ref-mobile src/features/accounts/AccountDetailsScreen.tsx
// Host differences only: nsh signal + refHostAdapter/refAccountHostPrimitives imports.
import { View, signal } from "nsh";

import type { AccountRecord } from "../../capabilities/account/types";
import type { WatchOnlyConversion } from "../../capabilities/account/watchOnlyConversion";
import { surfaceGroupChrome } from "../../ui/components/Card/surfaceGroupStyles";
import {
  CenteredPageHeader,
  NativeButton,
  RefAccountAvatar,
  RefAccountIdentity,
  RefBottomSheet,
  RefButton,
  RefField,
  Screen,
  ScrollView,
  RefText as Text,
} from "../../../../ui/refAccountHostPrimitives";
import { StyleSheet, useLocalization, useThemedStyles } from "../../../../ui/refHostAdapter";
import type { FresnicaAppTheme } from "../../../../ui/theme";
import { CopyAddressButton } from "./CopyAddressButton";
import { WatchOnlyConversionAction } from "./WatchOnlyConversionAction";

export type AccountDetailsScreenProps = Readonly<{
  account: AccountRecord;
  canHide: boolean;
  protectsLegacyBackup?: boolean;
  active?: boolean;
  onSend?: () => void;
  onManageAssets?: () => void;
  onRename: (label: string) => void | Promise<void>;
  onToggleHidden: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  copyPublicText: (text: string) => Promise<void>;
  onOpenRecovery?: () => void;
  recoveryButtonLabel?: string;
  onUpgradeWatchOnly?: () => void;
  readOnly?: boolean;
  prepareWatchOnlyConversion?: () => WatchOnlyConversion;
  onConverted?: () => void;
  onCompleteBackup?: () => void;
  onBack: () => void;
  extraSecurityContent?: JSX.Element;
}>;

type DeleteError = "pending" | "visible-required" | "pending-backup" | "generic";

export function AccountDetailsScreen(props: AccountDetailsScreenProps) {
  const { t } = useLocalization();
  const styles = useThemedStyles(createStyles);
  const renameVisible = signal(false);
  const draftLabel = signal(props.account.label);
  const renameState = signal<"idle" | "saving" | "error">("idle");
  const visibilityState = signal<"idle" | "saving" | "error">("idle");
  const deleteVisible = signal(false);
  const deleteState = signal<"idle" | "deleting">("idle");
  const deleteError = signal<DeleteError | undefined>(undefined);
  const isActive = () => props.active ?? true;
  const protectsLegacyBackup = () => props.protectsLegacyBackup ?? false;

  const openRename = () => {
    draftLabel.set(props.account.label);
    renameState.set("idle");
    renameVisible.set(true);
  };

  const closeRename = () => {
    if (renameState() === "saving") return;
    renameVisible.set(false);
    renameState.set("idle");
  };

  const saveRename = async () => {
    if (renameState() === "saving") return;
    renameState.set("saving");
    try {
      await props.onRename(draftLabel());
      renameVisible.set(false);
      renameState.set("idle");
    } catch {
      renameState.set("error");
    }
  };

  const toggleHidden = async () => {
    if (visibilityState() === "saving") return;
    visibilityState.set("saving");
    try {
      await props.onToggleHidden();
      visibilityState.set("idle");
    } catch {
      visibilityState.set("error");
    }
  };

  const openDelete = () => {
    deleteError.set(undefined);
    deleteState.set("idle");
    deleteVisible.set(true);
  };

  const closeDelete = () => {
    if (deleteState() === "deleting") return;
    deleteVisible.set(false);
    deleteError.set(undefined);
  };

  const confirmDelete = async () => {
    if (deleteState() === "deleting") return;
    deleteState.set("deleting");
    deleteError.set(undefined);
    try {
      await props.onDelete();
    } catch (error) {
      deleteState.set("idle");
      deleteError.set(resolveDeleteError(error));
    }
  };

  const networkLabel = () =>
    props.account.networkId === "stellar-mainnet" || props.account.networkId === "stellar-testnet"
      ? t(`networkManage.name.${props.account.networkId}`)
      : props.account.networkId;

  return (
    <Screen scrollable={false} contentInset="none">
      <CenteredPageHeader
        compact
        title={t("accounts.details.title")}
        backLabel={t("common.back")}
        onBack={props.onBack}
      />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.identityBlock}>
          <RefAccountIdentity
            address={props.account.address}
            avatar={
              <RefAccountAvatar
                address={props.account.address}
                active={isActive() && !props.account.hidden}
                size={49}
              />
            }
            name={props.account.label || t("accounts.defaultLabel")}
            stacked
            showAddress={false}
          />
          <RefButton label={t("accounts.rename.open")} onPress={openRename} variant="ghost" />
        </View>

        <View style={styles.section}>
          <DetailRow
            label={t("accounts.details.identity")}
            value={t(`accounts.select.kind.${props.account.identityKind}`)}
            styles={styles}
          />
          <If when={props.readOnly}>
            <DetailRow
              label={t("accounts.convert.access")}
              value={t("accounts.access.readOnly")}
              styles={styles}
            />
          </If>
          <DetailRow label={t("accounts.details.network")} value={networkLabel()} styles={styles} />
          <DetailRow
            label={t("accounts.details.visibility")}
            value={t(props.account.hidden ? "accounts.hidden" : "accounts.visible")}
            styles={styles}
          />
          <View style={styles.addressRow}>
            <CopyAddressButton
              address={props.account.address}
              copyPublicText={props.copyPublicText}
              numberOfLines={0}
              addressStyle={styles.address}
              appearance="interface-flow"
            />
          </View>
        </View>

        <If when={!props.account.hidden && (props.onSend || props.onManageAssets)}>
          <Text style={styles.sectionLabel}>{t("accounts.details.walletActions")}</Text>
          <View style={styles.walletActions}>
            <If when={props.onSend}>
              <View style={styles.walletAction}>
                <NativeButton
                  appearance="interface-flow"
                  label={t("nav.send")}
                  variant="primary"
                  onPress={props.onSend!}
                />
              </View>
            </If>
            <If when={props.onManageAssets}>
              <View style={styles.walletAction}>
                <NativeButton
                  appearance="interface-flow"
                  label={t("accounts.details.manageAssets")}
                  variant="secondary"
                  onPress={props.onManageAssets!}
                />
              </View>
            </If>
          </View>
        </If>

        <If
          when={
            props.onOpenRecovery ||
            props.onCompleteBackup ||
            props.onUpgradeWatchOnly ||
            props.prepareWatchOnlyConversion ||
            props.extraSecurityContent
          }
        >
          <Text style={styles.sectionLabel}>{t("settings.security")}</Text>
          <View style={styles.actionRow}>
            <If
              when={props.onCompleteBackup}
              else={
                <If
                  when={props.onOpenRecovery}
                  else={
                    <If when={props.onUpgradeWatchOnly}>
                      <RefButton
                        label={t("accounts.upgrade.title")}
                        onPress={props.onUpgradeWatchOnly!}
                        variant="secondary"
                      />
                    </If>
                  }
                >
                  <RefButton
                    label={props.recoveryButtonLabel ?? t("recovery.title")}
                    onPress={props.onOpenRecovery!}
                    variant="secondary"
                  />
                </If>
              }
            >
              <RefButton
                label={t("accounts.backup.complete")}
                onPress={props.onCompleteBackup!}
                variant="secondary"
              />
            </If>
            <If when={props.prepareWatchOnlyConversion && props.onConverted}>
              <WatchOnlyConversionAction
                active={isActive()}
                prepare={props.prepareWatchOnlyConversion!}
                onConverted={props.onConverted!}
              />
            </If>
            {props.extraSecurityContent}
          </View>
        </If>

        <Text style={styles.sectionLabel}>{t("accounts.localActions")}</Text>
        <View style={styles.actionRow}>
          <RefButton
            disabled={
              visibilityState() === "saving" ||
              (!props.account.hidden && (!props.canHide || protectsLegacyBackup()))
            }
            label={
              visibilityState() === "saving"
                ? t("accounts.visibility.saving")
                : props.account.hidden
                  ? t("accounts.visibility.restore")
                  : t("accounts.visibility.hide")
            }
            onPress={toggleHidden}
            variant="secondary"
          />
          <If when={!props.account.hidden && (!props.canHide || protectsLegacyBackup())}>
            <Text style={styles.lifecycleNote}>
              {t(
                protectsLegacyBackup()
                  ? "accounts.backup.beforeRemovingSigner"
                  : "accounts.visibility.lastVisible",
              )}
            </Text>
          </If>
          <If when={visibilityState() === "error"}>
            <Text accessibilityLiveRegion="polite" style={styles.lifecycleError}>
              {t("accounts.visibility.error")}
            </Text>
          </If>
          <NativeButton
            appearance="interface-flow"
            size="lg"
            label={t("accounts.delete.open")}
            disabled={!!props.onCompleteBackup || protectsLegacyBackup()}
            onPress={openDelete}
            variant="danger-outline"
          />
          <If when={props.onCompleteBackup}>
            <Text style={styles.lifecycleNote}>{t("accounts.backup.beforeDelete")}</Text>
          </If>
        </View>
      </ScrollView>

      <RefBottomSheet
        variant="content"
        onClose={closeRename}
        closeDisabled={renameState() === "saving"}
        title={t("accounts.rename.title")}
        visible={renameVisible()}
        avoidAndroidKeyboard
      >
        <ScrollView contentContainerStyle={styles.renameContent} keyboardShouldPersistTaps="handled">
          <Text style={styles.sheetNote}>{t("accounts.rename.description")}</Text>
          <RefField
            accessibilityLabel={t("accounts.rename.field")}
            autoCapitalize="sentences"
            label={t("accounts.rename.field")}
            onChangeText={(v) => draftLabel.set(v)}
            placeholder={t("accounts.rename.placeholder")}
            value={draftLabel()}
          />
          <If when={renameState() === "error"}>
            <Text accessibilityLiveRegion="polite" style={styles.renameError}>
              {t("accounts.rename.error")}
            </Text>
          </If>
          <View style={styles.renameActions}>
            <View style={styles.walletAction}>
              <RefButton
                disabled={renameState() === "saving"}
                label={t("accounts.rename.cancel")}
                onPress={closeRename}
                variant="secondary"
              />
            </View>
            <View style={styles.walletAction}>
              <RefButton
                disabled={renameState() === "saving"}
                label={renameState() === "saving" ? t("accounts.rename.saving") : t("accounts.rename.save")}
                onPress={saveRename}
              />
            </View>
          </View>
        </ScrollView>
      </RefBottomSheet>

      <RefBottomSheet
        variant="content"
        onClose={closeDelete}
        closeDisabled={deleteState() === "deleting"}
        title={t("accounts.delete.title")}
        visible={deleteVisible()}
      >
        <ScrollView contentContainerStyle={styles.renameContent} keyboardShouldPersistTaps="handled">
          <Text style={styles.sheetNote}>{t("accounts.delete.description")}</Text>
          <If when={deleteError()}>
            {(err) => (
              <Text accessibilityLiveRegion="polite" style={styles.lifecycleError}>
                {t(deleteErrorKey(err()))}
              </Text>
            )}
          </If>
          <View style={styles.renameActions}>
            <View style={styles.walletAction}>
              <RefButton
                disabled={deleteState() === "deleting"}
                label={t("accounts.delete.cancel")}
                onPress={closeDelete}
                variant="secondary"
              />
            </View>
            <View style={styles.walletAction}>
              <NativeButton
                appearance="interface-flow"
                label={t("accounts.delete.confirm")}
                loading={deleteState() === "deleting"}
                loadingLabel={t("accounts.delete.deleting")}
                onPress={confirmDelete}
                variant="danger"
              />
            </View>
          </View>
        </ScrollView>
      </RefBottomSheet>
    </Screen>
  );
}

function resolveDeleteError(error: unknown): DeleteError {
  if (error instanceof Error && error.message === "account-delete-blocked-by-pending-submission")
    return "pending";
  if (error instanceof Error && error.message === "account-delete-requires-visible-account")
    return "visible-required";
  if (error instanceof Error && error.message === "account-removal-blocked-by-pending-backup")
    return "pending-backup";
  return "generic";
}

function deleteErrorKey(error: DeleteError): string {
  if (error === "pending") return "accounts.delete.pendingError";
  if (error === "visible-required") return "accounts.delete.visibleRequired";
  if (error === "pending-backup") return "accounts.backup.beforeRemovingSigner";
  return "accounts.delete.error";
}

type Styles = ReturnType<typeof createStyles>;

function DetailRow(props: Readonly<{ label: string; value: string; styles: Styles }>) {
  return (
    <View style={props.styles.detailRow}>
      <Text style={props.styles.detailLabel}>{props.label}</Text>
      <Text numberOfLines={2} selectable style={props.styles.detailValue}>
        {props.value}
      </Text>
    </View>
  );
}

function createStyles(theme: FresnicaAppTheme) {
  return StyleSheet.create({
    content: { paddingBottom: 34 },
    identityBlock: {
      ...surfaceGroupChrome(theme).card,
      alignItems: "center",
      margin: 16,
      paddingHorizontal: 16,
      paddingVertical: 20,
      gap: theme.spacing.sm,
    },
    addressRow: { paddingHorizontal: 13, paddingVertical: 5, minHeight: 55, justifyContent: "center" },
    address: { fontSize: 11, lineHeight: 17, color: theme.colors.textPrimary },
    section: { ...surfaceGroupChrome(theme).card, marginHorizontal: 16 },
    detailRow: {
      minHeight: 47,
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 13,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      gap: 12,
    },
    detailLabel: { maxWidth: "45%", flexShrink: 1, fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary },
    detailValue: { flex: 1, fontSize: 11, lineHeight: 16, color: theme.colors.textPrimary, fontWeight: "600", textAlign: "right" },
    sectionLabel: { paddingHorizontal: 17, paddingTop: 19, paddingBottom: 9, fontSize: 12, color: theme.colors.textSecondary, fontWeight: "700" },
    actionRow: { paddingHorizontal: 16, gap: 10 },
    walletActions: { paddingHorizontal: 16, flexDirection: "row", flexWrap: "wrap", gap: 9 },
    walletAction: { flexGrow: 1, flexBasis: 125, minWidth: 0 },
    lifecycleNote: { ...theme.typography.caption, color: theme.colors.textTertiary },
    lifecycleError: { ...theme.typography.body, color: theme.colors.negative },
    renameContent: { gap: 13, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },
    renameActions: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
    sheetNote: { fontSize: 13, lineHeight: 20, color: theme.colors.textSecondary },
    renameError: { ...theme.typography.body, color: theme.colors.negative },
  });
}
