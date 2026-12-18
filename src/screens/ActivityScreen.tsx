import { Text, View } from "nsh";
import { Card, PrimaryButton, SectionTitle } from "../components/Ui";
import {
  operations,
  palette,
  refreshHorizon,
  selectedAccount,
  shortAddress,
  submissions,
} from "../state/wallet";

export function ActivityScreen() {
  return (
    <View style={{ gap: 14 }}>
      <Card gap={10}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <SectionTitle
            title="Ledger activity"
            subtitle={
              selectedAccount()
                ? shortAddress(selectedAccount()!.address)
                : "Select an account on Home"
            }
          />
          <PrimaryButton label="Refresh activity" onPress={() => void refreshHorizon()} />
        </View>

        <If
          when={operations().length > 0}
          else={
            <Text style={{ fontSize: 13, color: palette().contentMuted }}>
              No Horizon operations loaded yet.
            </Text>
          }
        >
          <Each of={operations()} key={(op) => op.id}>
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
                  {`${op().type} · ${op().successful ? "Confirmed" : "Failed"} · ${op().createdAt}`}
                </Text>
              </View>
            )}
          </Each>
        </If>
      </Card>

      <Card gap={8}>
        <SectionTitle
          title="Local submission journal (redb)"
          subtitle="Stored atomically per account and cleared on account removal"
        />
        <If
          when={submissions().length > 0}
          else={
            <Text style={{ fontSize: 13, color: palette().contentMuted }}>
              No local signing records for this account.
            </Text>
          }
        >
          <Each of={submissions()} key={(entry) => entry.txHash}>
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
                  {`${entry().kind} · ${entry().status} · ${entry().txHash}`}
                </Text>
              </View>
            )}
          </Each>
        </If>
      </Card>
    </View>
  );
}
