import { View, Text, mount, signal } from "nsh";
import { Button } from "nsh/base";
import { AccountPickerSheet } from "../../../features/accounts/AccountPickerSheet";
import type { AccountRecord } from "../../../capabilities/account/types";

const now = new Date(0);
export const ADDR_A = "GAAA" + "B".repeat(48) + "ZZZZ";
export const ADDR_B = "GAAA" + "C".repeat(48) + "ZZZZ";
export const ADDR_C = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const ADDR_CONTRACT = "C" + "D".repeat(55);

const BASE_ACCOUNTS: AccountRecord[] = [
  { id: "a1", address: ADDR_A, identityKind: "classic", networkId: "stellar-mainnet", label: "Treasury", sortOrder: 0, hidden: false, createdAt: now, updatedAt: now },
  { id: "a2", address: ADDR_B, identityKind: "classic", networkId: "stellar-mainnet", label: ADDR_B, sortOrder: 1, hidden: false, createdAt: now, updatedAt: now },
  { id: "a3", address: ADDR_C, identityKind: "classic", networkId: "stellar-mainnet", label: "Watch", sortOrder: 2, hidden: false, createdAt: now, updatedAt: now },
];
const PENDING_ACC: AccountRecord = {
  id: "p1", address: ADDR_CONTRACT, identityKind: "contract", networkId: "stellar-mainnet", label: "Pending", sortOrder: 3, hidden: false, createdAt: now, updatedAt: now,
};

let holdRes: (() => void) | null = null;
let failSelect = false;

export function AccountPickerFixture() {
  const visible = signal(false);
  const active = signal(true);
  const hide = signal(false);
  const withPending = signal(false);
  const withAdd = signal(true);
  const withDeferred = signal(false);
  const selectedId = signal("a1");
  const selectedLog = signal<string[]>([]);
  const addCalls = signal(0);
  const closeCalls = signal(0);
  const toggleCalls = signal(0);

  return (
    <View style={{ flex: 1, padding: 10, gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Button onPress={() => visible.set(true)}><Text>Open Sheet</Text></Button>
        <Button onPress={() => visible.set(false)}><Text>Close Sheet</Text></Button>
        <Button onPress={() => hide.set(!hide())}><Text>Flip Hide</Text></Button>
        <Button onPress={() => active.set(false)}><Text>Deactivate</Text></Button>
        <Button onPress={() => withPending.set(true)}><Text>Add Pending</Text></Button>
        <Button onPress={() => withDeferred.set(true)}><Text>Add Deferred</Text></Button>
        <Button onPress={() => withAdd.set(false)}><Text>Omit Add</Text></Button>
        <Button onPress={() => { failSelect = true; }}><Text>Arm SelectFail</Text></Button>
        <Button onPress={() => { holdRes?.(); holdRes = null; }}><Text>Release Hold</Text></Button>
      </View>

      <Text>{`SEL:${selectedLog().join(",")};ADD:${addCalls()};CLOSE:${closeCalls()};TOG:${toggleCalls()};VIS:${visible()}`}</Text>

      <AccountPickerSheet
        accounts={BASE_ACCOUNTS}
        pendingBackupAccount={withPending() ? PENDING_ACC : undefined}
        deferredBackupAccountIds={withDeferred() ? ["a1"] : undefined}
        selectedAccountId={selectedId()}
        visible={visible()}
        active={active()}
        hideAddresses={hide()}
        onToggleAddresses={() => { toggleCalls.set(toggleCalls() + 1); hide.set(!hide()); }}
        isWatchOnlyAccount={(id) => id === "a3"}
        onAddAccount={withAdd() ? () => { addCalls.set(addCalls() + 1); } : undefined}
        onRequestClose={() => { closeCalls.set(closeCalls() + 1); visible.set(false); }}
        onSelectAccount={async (id) => {
          selectedLog.set([...selectedLog(), id]);
          if (failSelect) {
            failSelect = false;
            throw new Error("save-failed");
          }
          if (id === "a2") {
            await new Promise<void>((res) => { holdRes = res; });
          }
          selectedId.set(id);
        }}
      />
    </View>
  );
}

mount(() => <AccountPickerFixture />);
