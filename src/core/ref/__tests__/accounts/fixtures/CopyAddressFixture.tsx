import { View, Text, mount, signal } from "nsh";
import { Button } from "nsh/base";
import { CopyAddressButton, type CopyAddressStatus } from "../../../features/accounts/CopyAddressButton";
import { setLocale } from "../../../../../state/wallet";
import {
  clearRecentAccessibilityAnnouncements,
  getRecentAccessibilityAnnouncements,
} from "../../../../../ui/refHostAdapter";

export const FULL_ADDR = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const ORDER_ID = "9007199254740993";
export const TX_HASH = "ab12cd34".repeat(8);

let holdResolve: (() => void) | null = null;
let failOnce = false;

export function CopyAddressFixture() {
  const mode = signal<"row" | "full" | "order" | "hash" | "fullHash" | "iconOnly" | "buttonOnly">("row");
  const show = signal(true);
  const statuses = signal<CopyAddressStatus[]>([]);
  const copiedValues = signal<string[]>([]);
  const callCount = signal(0);
  const annCount = signal(0);
  const lastAnn = signal("");

  const copyFn = (text: string): Promise<void> => {
    callCount.set(callCount() + 1);
    if (failOnce) {
      failOnce = false;
      return Promise.reject(new Error("native-secret-diagnostic"));
    }
    copiedValues.set([...copiedValues(), text]);
    return Promise.resolve();
  };

  const holdCopy = (text: string): Promise<void> => {
    callCount.set(callCount() + 1);
    copiedValues.set([...copiedValues(), text]);
    return new Promise<void>((res) => { holdResolve = res; });
  };

  return (
    <View style={{ flex: 1, padding: 12, gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Button onPress={() => { mode.set("row"); copiedValues.set([]); callCount.set(0); failOnce = false; statuses.set([]); show.set(true); clearRecentAccessibilityAnnouncements(); }}><Text>Mode Row</Text></Button>
        <Button onPress={() => { mode.set("full"); statuses.set([]); }}><Text>Mode Full</Text></Button>
        <Button onPress={() => { mode.set("order"); statuses.set([]); }}><Text>Mode Order</Text></Button>
        <Button onPress={() => { mode.set("hash"); statuses.set([]); }}><Text>Mode Hash</Text></Button>
        <Button onPress={() => { mode.set("fullHash"); statuses.set([]); }}><Text>Mode FullHash</Text></Button>
        <Button onPress={() => { mode.set("iconOnly"); statuses.set([]); }}><Text>Mode IconOnly</Text></Button>
        <Button onPress={() => { mode.set("buttonOnly"); statuses.set([]); }}><Text>Mode ButtonOnly</Text></Button>
        <Button onPress={() => { failOnce = true; }}><Text>Arm FailOnce</Text></Button>
        <Button onPress={() => { holdResolve?.(); holdResolve = null; }}><Text>Release Hold</Text></Button>
        <Button onPress={() => { show.set(false); }}><Text>Unmount</Text></Button>
        <Button onPress={() => { void setLocale("zh"); }}><Text>Locale ZH</Text></Button>
        <Button onPress={() => { void setLocale("en"); }}><Text>Locale EN</Text></Button>
        <Button onPress={() => {
          const list = getRecentAccessibilityAnnouncements();
          annCount.set(list.length);
          lastAnn.set(list[list.length - 1] ?? "");
        }}><Text>Read Ann</Text></Button>
      </View>

      <Text>{`CALLS:${callCount()};COPIED:${copiedValues().join("|")};STATUS:${statuses().join(",")};ANN:${annCount()}:${lastAnn()}`}</Text>

      <If when={show()}>
        <If when={mode() === "row"}>
          <CopyAddressButton address={FULL_ADDR} copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
          <CopyAddressButton address={FULL_ADDR} copyPublicText={holdCopy} />
        </If>
        <If when={mode() === "full"}>
          <CopyAddressButton address={FULL_ADDR} numberOfLines={0} appearance="interface-flow" copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
        </If>
        <If when={mode() === "order"}>
          <CopyAddressButton address={ORDER_ID} kind="order-id" copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
        </If>
        <If when={mode() === "hash"}>
          <CopyAddressButton address={TX_HASH} kind="transaction-hash" copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
        </If>
        <If when={mode() === "fullHash"}>
          <CopyAddressButton address={TX_HASH} kind="transaction-hash" fullHash copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
        </If>
        <If when={mode() === "iconOnly"}>
          <CopyAddressButton address={FULL_ADDR} iconOnly copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
        </If>
        <If when={mode() === "buttonOnly"}>
          <CopyAddressButton address={TX_HASH} kind="transaction-hash" buttonOnly copyPublicText={copyFn} onStatusChange={(s) => statuses.set([...statuses(), s])} />
        </If>
      </If>
    </View>
  );
}

mount(() => <CopyAddressFixture />);
