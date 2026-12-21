// Full-page OperationDetailsScreen aligned 1:1 with ref-mobile/src/features/activity/OperationDetailsScreen.tsx
import { Clipboard, Scroll, Text, View, type JSX } from "nsh";
import { t } from "../i18n";
import { activityStack, openDappInBrowser, selectedOperation } from "../state/navigation";
import { transactionExplorerUrl } from "../core/ref/transactionExplorer";
import {
  appTheme,
  balanceLoading,
  contacts,
  formatDisplayAmount,
  network,
  refreshHorizon,
  shortAddress,
  statusBanner,
  wallets,
} from "../state/wallet";
import {
  AppIcon,
  CopyAddressButton,
  FresnicaButton,
  GroupedCard,
  IconButton,
  StatusPill,
  StickyBottomBar,
  SubpageHeader,
  TokenAvatar,
} from "../ui/components";

function resolveParticipant(addr?: string | null): string {
  if (!addr) return "—";
  const w = wallets().find((x) => x.address === addr);
  if (w) return `${w.name} (${shortAddress(addr)})`;
  const c = contacts().find((x) => x.address === addr);
  if (c) return `${c.name} (${shortAddress(addr)})`;
  return shortAddress(addr);
}

function OpRow(props: { label: string; value: string; mono?: boolean; trailing?: JSX.Element; last?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 48,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: appTheme().colors.separatorSubtle,
      }}
    >
      <Text style={{ fontSize: 13, fontWeight: "600", color: appTheme().colors.textSecondary }}>
        {props.label}
      </Text>
      <Text
        style={{
          flex: 1,
          textAlign: "right",
          fontSize: props.mono ? 11 : 13,
          lineHeight: props.mono ? 15 : 18,
          fontWeight: "600",
          color: appTheme().colors.textPrimary,
        }}
      >
        {props.value}
      </Text>
      <If when={props.trailing}>{(el) => el()}</If>
    </View>
  );
}

export function OperationDetailsScreen() {
  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title={t("activity.details")}
        onBack={() => {
          selectedOperation.set(null);
          activityStack.pop();
        }}
        trailing={
          <IconButton
            icon="refreshCw"
            size={18}
            color={balanceLoading() ? appTheme().colors.actionPrimary : appTheme().colors.textSecondary}
            accessibilityLabel={t("common.refresh")}
            onPress={() => void refreshHorizon({ force: true })}
          />
        }
      />

      <If when={selectedOperation()}>
        {(op) => {
          const assetId = () => op().asset || "XLM";
          const assetCode = () => assetId().split(":")[0] || "XLM";
          const explorerUrl = () => {
            const netId = network() === "mainnet" ? "stellar-mainnet" : "stellar-testnet";
            return transactionExplorerUrl(netId, op().txHash);
          };

          return (
            <View style={{ flex: 1 }}>
              <Scroll style={{ flex: 1 }}>
                <View style={{ padding: 16, paddingBottom: 24, gap: 18 }}>
                  {/* Centered Operation Hero */}
                  <View style={{ alignItems: "center", paddingTop: 14, paddingBottom: 10, gap: 8 }}>
                    <If
                      when={Boolean(op().amount)}
                      else={
                        <View
                          style={{
                            width: 56,
                            height: 56,
                            borderRadius: 16,
                            backgroundColor: appTheme().colors.surfaceMuted,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <AppIcon name="arrowLeftRight" size={26} color={appTheme().colors.actionPrimary} />
                        </View>
                      }
                    >
                      <TokenAvatar identity={assetId()} size={56} />
                    </If>
                    <If when={op().amount}>
                      {(amt) => (
                        <Text style={{ fontSize: 28, lineHeight: 34, fontWeight: "800", color: appTheme().colors.textPrimary }}>
                          {formatDisplayAmount(amt())} {assetCode()}
                        </Text>
                      )}
                    </If>
                    <Text style={{ fontSize: 15, fontWeight: "600", color: appTheme().colors.textSecondary }}>
                      {op().summary}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <StatusPill label={op().type} tone="primary" />
                      <Text style={{ fontSize: 12, color: appTheme().colors.textTertiary }}>
                        {op().createdAt}
                      </Text>
                    </View>
                  </View>

                  <GroupedCard>
                    <OpRow label={t("activity.type")} value={op().type} />
                    <If when={Boolean(op().from)}>
                      <OpRow label={t("activity.from")} value={resolveParticipant(op().from)} />
                    </If>
                    <If when={Boolean(op().to)}>
                      <OpRow label={t("activity.to")} value={resolveParticipant(op().to)} />
                    </If>
                    <If when={Boolean(op().amount)}>
                      <OpRow label={t("common.amount")} value={`${formatDisplayAmount(op().amount!)} ${assetCode()}`} />
                    </If>
                    <OpRow label={t("activity.timestamp")} value={op().createdAt} />
                    <OpRow label={t("activity.opId")} value={op().operationId} mono={true} />
                    <OpRow
                      label={t("activity.txHash")}
                      value={shortAddress(op().txHash)}
                      mono={true}
                      trailing={<CopyAddressButton address={op().txHash} label={t("activity.copyTxHash")} />}
                      last={true}
                    />
                  </GroupedCard>
                </View>
              </Scroll>

              <StickyBottomBar>
                <If when={Boolean(explorerUrl())}>
                  <FresnicaButton
                    label={t("activity.viewExplorer")}
                    icon="globe"
                    onPress={() => {
                      const url = explorerUrl();
                      if (url) openDappInBrowser(url);
                    }}
                  />
                </If>
                <FresnicaButton
                  label={t("activity.copyTxHash")}
                  variant="secondary"
                  icon="copy"
                  onPress={() => {
                    void Clipboard.writeText(op().txHash);
                    statusBanner.set(t("activity.copiedTxHash"));
                  }}
                />
              </StickyBottomBar>
            </View>
          );
        }}
      </If>
    </View>
  );
}
