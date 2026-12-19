import { Clipboard, Text, View, computed, signal } from "nsh";
import {
  appTheme,
  historyOps,
  pendingTxs,
  refreshHorizon,
  selectedWallet,
  sessionSubmissions,
  shortAddress,
  statusBanner,
} from "../state/wallet";
import type { HistoryOperation } from "../types";
import {
  BottomSheet,
  FresnicaButton,
  FresnicaCard,
  ListRow,
  SectionTitle,
  SelectableChip,
  StateView,
} from "../ui/components";

type ActivityFilter = "all" | "payment" | "claimable" | "trustline" | "offer";

export function ActivityScreen() {
  const filter = signal<ActivityFilter>("all");
  const selectedOp = signal<HistoryOperation | null>(null);

  const filteredOps = computed(() => {
    const f = filter();
    const list = historyOps();
    if (f === "all") return list;
    return list.filter((op) => {
      const t = op.type.toLowerCase();
      if (f === "payment") return t.includes("payment") || t.includes("create_account");
      if (f === "claimable") return t.includes("claim");
      if (f === "trustline") return t.includes("trust");
      if (f === "offer") return t.includes("offer");
      return true;
    });
  });

  return (
    <View style={{ gap: 14 }}>
      <FresnicaCard gap={10}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <SectionTitle
            title="Ledger activity"
            subtitle={
              selectedWallet()
                ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
                : "Select a wallet on Home"
            }
          />
          <FresnicaButton label="Refresh activity" compact={true} onPress={() => void refreshHorizon()} />
        </View>

        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          <SelectableChip label="All" selected={filter() === "all"} onPress={() => filter.set("all")} />
          <SelectableChip label="Payments" selected={filter() === "payment"} onPress={() => filter.set("payment")} />
          <SelectableChip label="Claimable" selected={filter() === "claimable"} onPress={() => filter.set("claimable")} />
          <SelectableChip label="Trustlines" selected={filter() === "trustline"} onPress={() => filter.set("trustline")} />
          <SelectableChip label="Offers" selected={filter() === "offer"} onPress={() => filter.set("offer")} />
        </View>

        <If
          when={filteredOps().length > 0}
          else={
            <StateView
              title="No matching operations"
              message="Tap Refresh activity or switch filter chips."
            />
          }
        >
          <Each of={filteredOps()} key={(op) => op.operationId}>
            {(op) => (
              <ListRow
                title={op().summary}
                subtitle={`${op().createdAt} · ${op().txHash.slice(0, 12)}...`}
                chevron={true}
                onPress={() => selectedOp.set(op())}
              />
            )}
          </Each>
        </If>
      </FresnicaCard>

      <FresnicaCard gap={10}>
        <SectionTitle
          title="Pending & recent submissions"
          subtitle="fresnica-client pending-transactions.json + local session log"
        />
        <If
          when={pendingTxs().length === 0 && sessionSubmissions().length === 0}
          else={
            <View style={{ gap: 4 }}>
              <Each of={pendingTxs()} key={(p) => p.tx_hash}>
                {(p) => (
                  <ListRow
                    title={`Pending ${p().kind} · ${shortAddress(p().account)}`}
                    subtitle={`${p().submitted_at} · ${p().tx_hash}`}
                  />
                )}
              </Each>
              <Each of={sessionSubmissions()} key={(s) => s.id}>
                {(entry) => (
                  <ListRow
                    title={entry().summary}
                    subtitle={`${entry().kind} · ${entry().status} · ${entry().hash}`}
                  />
                )}
              </Each>
            </View>
          }
        >
          <Text style={{ fontSize: 13, color: appTheme().colors.textTertiary }}>
            No pending or session transactions recorded yet.
          </Text>
        </If>
      </FresnicaCard>

      <BottomSheet
        open={selectedOp() !== null}
        title="Operation Details"
        onClose={() => selectedOp.set(null)}
      >
        <If when={selectedOp()}>
          {(op) => (
            <View style={{ gap: 8 }}>
              <Text style={{ ...appTheme().typography.label, color: appTheme().colors.textPrimary }}>
                {op().summary}
              </Text>
              <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                {`Operation ID: ${op().operationId}`}
              </Text>
              <Text style={{ ...appTheme().typography.caption, color: appTheme().colors.textSecondary }}>
                {`Type: ${op().type} · ${op().createdAt}`}
              </Text>
              <Text style={{ fontSize: 11, color: appTheme().colors.textSecondary }}>
                {`Tx Hash: ${op().txHash}`}
              </Text>
              <FresnicaButton
                label="Copy tx hash"
                variant="secondary"
                compact={true}
                onPress={() => {
                  void Clipboard.writeText(op().txHash);
                  statusBanner.set("Copied tx hash");
                }}
              />
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
