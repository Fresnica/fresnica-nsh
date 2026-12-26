import { View, Text, signal, mount } from "nsh";
import { Button } from "nsh/base";
import { PendingBackupBadge } from "../../core/ref/features/accounts/PendingBackupBadge";
import { CopyAddressButton, type CopyAddressStatus } from "../../features/accounts/CopyAddressButton";
import { AccountPickerSheet } from "../../features/accounts/AccountPickerSheet";
import { setLocale, setThemeMode } from "../../state/wallet";

const COLLIDE_A = "GAAA" + "B".repeat(48) + "ZZZZ";
const COLLIDE_B = "GAAA" + "C".repeat(48) + "ZZZZ";
const SAMPLE_HASH = "ab12cd34".repeat(8);
const SAMPLE_ORDER = "9007199254740993";

let resolveHeld: (() => void) | null = null;
let heldCalls = 0;
let retryAttempt = 0;

export function AccountReuseFixture() {
  const rowStatuses = signal<CopyAddressStatus[]>([]);
  const retryStatuses = signal<CopyAddressStatus[]>([]);
  const pickerOpen = signal(false);
  const pickerHide = signal(false);

  return (
    <View style={{ flex: 1, padding: 12, gap: 12 }}>
      <PendingBackupBadge />

      <Button onPress={() => { void setThemeMode("dark"); void setLocale("en"); }}>
        <Text>Mode EN Dark</Text>
      </Button>
      <Button onPress={() => { void setThemeMode("light"); void setLocale("zh"); }}>
        <Text>Mode ZH Light</Text>
      </Button>
      <Button onPress={() => { void setThemeMode("dark"); void setLocale("zh"); }}>
        <Text>Mode ZH Dark</Text>
      </Button>
      <Button onPress={() => { void setThemeMode("light"); void setLocale("zh-TW"); }}>
        <Text>Mode TW Light</Text>
      </Button>
      <Button onPress={() => { void setThemeMode("dark"); void setLocale("zh-TW"); }}>
        <Text>Mode TW Dark</Text>
      </Button>
      <Button onPress={() => { void setThemeMode("light"); void setLocale("en"); }}>
        <Text>Mode EN Light</Text>
      </Button>

      <CopyAddressButton
        address={COLLIDE_A}
        onStatusChange={(s) => rowStatuses.set([...rowStatuses(), s])}
        copyPublicText={() => {
          heldCalls += 1;
          return new Promise<void>((resolve) => { resolveHeld = resolve; });
        }}
      />
      <Text>{`ROW_CALLS:${heldCalls};ROW_STATUS:${rowStatuses().join(",")}`}</Text>
      <Button onPress={() => resolveHeld?.()}>
        <Text>Release Hold</Text>
      </Button>

      <CopyAddressButton
        address={SAMPLE_ORDER}
        kind="order-id"
        onStatusChange={(s) => retryStatuses.set([...retryStatuses(), s])}
        copyPublicText={async () => {
          retryAttempt += 1;
          if (retryAttempt === 1) throw new Error("secret-native-diagnostic");
        }}
      />
      <Text>{`RETRY_STATUS:${retryStatuses().join(",")}`}</Text>

      <CopyAddressButton address={SAMPLE_HASH} kind="transaction-hash" iconOnly copyPublicText={async () => undefined} />
      <CopyAddressButton address={SAMPLE_HASH} kind="transaction-hash" buttonOnly copyPublicText={async () => undefined} />
      <CopyAddressButton address={SAMPLE_HASH} kind="transaction-hash" fullHash copyPublicText={async () => undefined} />

      <Button onPress={() => { pickerHide.set(false); pickerOpen.set(true); }}>
        <Text>Open Picker</Text>
      </Button>
      <Button onPress={() => { pickerHide.set(true); pickerOpen.set(true); }}>
        <Text>Open Discreet Picker</Text>
      </Button>

      <AccountPickerSheet
        open={pickerOpen()}
        wallets={[
          { name: "W1", label: "Treasury", address: COLLIDE_A, network: "mainnet", protected: true, walletType: "mnemonic", backupPending: true },
          { name: "W2", label: "Treasury", address: COLLIDE_B, network: "mainnet", protected: false, walletType: "watch-only", backupPending: false },
        ]}
        selectedWalletName="W1"
        hideAddresses={pickerHide()}
        isBackupPending={(w) => Boolean(w.backupPending)}
        displayName={(w) => w.label ?? w.name}
        onToggleAddresses={() => pickerHide.set(!pickerHide())}
        onAddAccount={() => undefined}
        onSelectWallet={() => undefined}
        onClose={() => pickerOpen.set(false)}
      />
    </View>
  );
}

mount(() => <AccountReuseFixture />);
