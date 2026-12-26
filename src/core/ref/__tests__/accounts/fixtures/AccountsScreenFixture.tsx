import { View, Text, mount, signal } from "nsh";
import { Button } from "nsh/base";
import { AccountsScreen } from "../../../features/accounts/AccountsScreen";
import type { AccountRecord } from "../../../capabilities/account/types";
import type { AccountMoveDirection } from "../../../capabilities/account/accountOrder";

const now = new Date(0);
export const ADDR_1 = "GAAA" + "B".repeat(48) + "ZZZZ";
export const ADDR_2 = "GAAA" + "C".repeat(48) + "ZZZZ";
export const ADDR_3 = "C" + "D".repeat(55);

const BASE: AccountRecord[] = [
  { id: "a1", address: ADDR_1, identityKind: "classic", networkId: "stellar-mainnet", label: "Main", sortOrder: 0, hidden: false, createdAt: now, updatedAt: now },
  { id: "a2", address: ADDR_2, identityKind: "classic", networkId: "stellar-testnet", label: "ReadOnly", sortOrder: 1, hidden: true, createdAt: now, updatedAt: now },
  { id: "a3", address: ADDR_3, identityKind: "contract", networkId: "stellar-mainnet", label: "Contract", sortOrder: 2, hidden: false, createdAt: now, updatedAt: now },
];

let failMove = false;

export function AccountsScreenFixture() {
  const list = signal<AccountRecord[]>(BASE);
  const withPending = signal(false);
  const withDeferred = signal(false);
  const opened = signal<string[]>([]);
  const moved = signal<string[]>([]);
  const copied = signal<string[]>([]);
  const added = signal(0);
  const backed = signal(0);
  const pendingOpened = signal(0);

  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Button onPress={() => { list.set(BASE); withPending.set(false); withDeferred.set(false); opened.set([]); moved.set([]); copied.set([]); added.set(0); backed.set(0); pendingOpened.set(0); failMove = false; }}><Text>Reset</Text></Button>
        <Button onPress={() => list.set([BASE[0]!])}><Text>Single</Text></Button>
        <Button onPress={() => withPending.set(true)}><Text>With Pending</Text></Button>
        <Button onPress={() => withDeferred.set(true)}><Text>With Deferred</Text></Button>
        <Button onPress={() => { failMove = true; }}><Text>Arm MoveFail</Text></Button>
      </View>
      <Text>{`OPEN:${opened().join(",")};MOVE:${moved().join(",")};COPY:${copied().length};ADD:${added()};BACK:${backed()};PEND:${pendingOpened()}`}</Text>
      <AccountsScreen
        accounts={list()}
        active={true}
        deferredBackupAccountIds={withDeferred() ? ["a1"] : undefined}
        pendingBackup={withPending() ? { accountId: "a1", onOpen: () => { pendingOpened.set(pendingOpened() + 1); } } : undefined}
        isWatchOnlyAccount={(id) => id === "a2"}
        onAddAccount={() => { added.set(added() + 1); }}
        onOpenAccount={(id) => { opened.set([...opened(), id]); }}
        onMoveAccount={async (id, dir: AccountMoveDirection) => {
          moved.set([...moved(), `${id}:${dir}`]);
          if (failMove) {
            failMove = false;
            throw new Error("reorder-failed");
          }
        }}
        copyPublicText={async (text) => { copied.set([...copied(), text]); }}
        onBack={() => { backed.set(backed() + 1); }}
      />
    </View>
  );
}

mount(() => <AccountsScreenFixture />);
