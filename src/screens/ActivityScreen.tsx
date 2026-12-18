import { Text, View } from "nsh";
import { Card, PrimaryButton, SectionTitle } from "../components/Ui";
import {
  historyOps,
  palette,
  pendingTxs,
  refreshHorizon,
  selectedWallet,
  sessionSubmissions,
  shortAddress,
} from "../state/wallet";

export function ActivityScreen() {
  return (
    <View style={{ gap: 14 }}>
      <Card gap={10}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <SectionTitle
            title="Ledger activity"
            subtitle={
              selectedWallet()
                ? `${selectedWallet()!.name} · ${shortAddress(selectedWallet()!.address)}`
                : "Select a wallet on Home"
            }
          />
          <PrimaryButton label="Refresh activity" onPress={() => void refreshHorizon()} />
        </View>

        <If
          when={historyOps().length > 0}
          else={
            <Text style={{ fontSize: 13, color: palette().contentMuted }}>
              No Horizon operations loaded yet.
            </Text>
          }
        >
          <Each of={historyOps()} key={(op) => op.operationId}>
            {(op) => (
              <View
                style={{
                  borderTopWidth: 1,
                  borderColor: palette().border,
                  paddingTop: 8,
                  gap: 2,
                }}
              >
                <Text style={{ fontWeight: "600", color: palette().contentPrimary }}>
                  {op().summary}
                </Text>
                <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                  {`${op().createdAt} · ${op().txHash.slice(0, 12)}...`}
                </Text>
              </View>
            )}
          </Each>
        </If>
      </Card>

      <Card gap={10}>
        <SectionTitle
          title="Pending & recent submissions"
          subtitle="fresnica-client pending-transactions.json + local session log"
        />
        <If
          when={pendingTxs().length === 0 && sessionSubmissions().length === 0}
          else={
            <View style={{ gap: 8 }}>
              <Each of={pendingTxs()} key={(p) => p.tx_hash}>
                {(p) => (
                  <View
                    style={{
                      borderTopWidth: 1,
                      borderColor: palette().border,
                      paddingTop: 8,
                      gap: 2,
                    }}
                  >
                    <Text style={{ fontWeight: "600", color: palette().contentPrimary }}>
                      {`Pending ${p().kind} · ${shortAddress(p().account)}`}
                    </Text>
                    <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                      {`${p().submitted_at} · ${p().tx_hash}`}
                    </Text>
                  </View>
                )}
              </Each>
              <Each of={sessionSubmissions()} key={(s) => s.id}>
                {(entry) => (
                  <View
                    style={{
                      borderTopWidth: 1,
                      borderColor: palette().border,
                      paddingTop: 8,
                      gap: 2,
                    }}
                  >
                    <Text style={{ fontWeight: "600", color: palette().contentPrimary }}>
                      {entry().summary}
                    </Text>
                    <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
                      {`${entry().kind} · ${entry().status} · ${entry().hash}`}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          }
        >
          <Text style={{ fontSize: 13, color: palette().contentMuted }}>
            No pending or session transactions recorded yet.
          </Text>
        </If>
      </Card>
    </View>
  );
}
