import { Text, View, signal } from "nsh";
import { FresnicaCrypto } from "fresnica/native";
import { Card, FieldInput, PrimaryButton, SecondaryButton, SectionTitle } from "../components/Ui";
import {
  contacts,
  network,
  palette,
  selectedAccount,
  sendMode,
  shortAddress,
  signAndJournalMessage,
  signTransactionXdrPreview,
} from "../state/wallet";

export function SendScreen() {
  const destination = signal("");
  const amount = signal("");
  const memo = signal("");
  const txXdr = signal("");
  const passcode = signal("");
  const reviewError = signal<string | null>(null);
  const signedOutput = signal<string | null>(null);

  const buildSummary = (): string | null => {
    const dest = destination().trim();
    const amt = amount().trim();
    if (!dest || !amt) {
      reviewError.set("Destination and amount are required");
      return null;
    }
    try {
      FresnicaCrypto.parseAccount(dest);
    } catch (err) {
      reviewError.set(err instanceof Error ? err.message : String(err));
      return null;
    }
    reviewError.set(null);
    return `payment:${network()}:${dest}:${amt}:${memo().trim()}`;
  };

  const handleSignReview = () => {
    signedOutput.set(null);
    if (txXdr().trim()) {
      const res = signTransactionXdrPreview(txXdr().trim(), passcode());
      if (!res.ok) {
        reviewError.set(res.error ?? "Signing failed");
      } else {
        reviewError.set(null);
        signedOutput.set(`Signed XDR: ${res.signedXdr}`);
        passcode.set("");
      }
      return;
    }
    const summary = buildSummary();
    if (!summary) return;
    const res = signAndJournalMessage(summary, passcode(), "payment-review-attestation");
    if (!res.ok) {
      reviewError.set(res.error ?? "Signing failed");
    } else {
      reviewError.set(null);
      signedOutput.set(`Signed attestation (SEP-53): ${res.signature}`);
      passcode.set("");
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <SectionTitle
          title="Send & Sign Review"
          subtitle={
            selectedAccount()
              ? `${selectedAccount()!.label} · ${shortAddress(selectedAccount()!.address)}`
              : "No account selected"
          }
        />
        <SecondaryButton label="Back to Home" onPress={() => sendMode.set(false)} />
      </View>

      <If when={network() === "mainnet"}>
        <Card>
          <Text style={{ color: palette().warning, fontWeight: "700" }}>
            Mainnet is locked in read-only preview mode. Signing is restricted to Testnet.
          </Text>
        </Card>
      </If>

      <Card gap={10}>
        <FieldInput
          label="Destination address"
          placeholder="G... or C..."
          value={destination()}
          onChange={(v) => destination.set(v)}
        />
        <If when={contacts().length > 0}>
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 12, color: palette().contentSecondary }}>
              Quick fill from contacts:
            </Text>
            <Each of={contacts()} key={(c) => c.id}>
              {(c) => (
                <SecondaryButton
                  label={`${c().name} (${shortAddress(c().address)})`}
                  onPress={() => {
                    destination.set(c().address);
                    if (c().memoValue) memo.set(c().memoValue ?? "");
                  }}
                />
              )}
            </Each>
          </View>
        </If>
        <FieldInput
          label="Amount (XLM)"
          placeholder="10.0"
          value={amount()}
          onChange={(v) => amount.set(v)}
        />
        <FieldInput
          label="Memo (optional)"
          placeholder="Text memo"
          value={memo()}
          onChange={(v) => memo.set(v)}
        />
        <FieldInput
          label="Unsigned transaction XDR base64 (optional)"
          placeholder="Paste base64 XDR to sign envelope"
          value={txXdr()}
          onChange={(v) => txXdr.set(v)}
        />
      </Card>

      <If
        when={selectedAccount()?.protected && network() === "testnet"}
        else={
          <Card>
            <Text style={{ color: palette().contentSecondary, fontSize: 13 }}>
              {selectedAccount()?.protected
                ? "Switch to Testnet to authorize protected signing."
                : "Watch-only accounts remain unsigned and cannot authorize transactions."}
            </Text>
          </Card>
        }
      >
        <Card gap={10}>
          <SectionTitle title="Authorize Testnet signing" />
          <FieldInput
            label="Signing passcode"
            placeholder="Enter wallet passcode"
            value={passcode()}
            masked={true}
            onChange={(v) => passcode.set(v)}
          />
          <PrimaryButton label="Verify & Sign" onPress={handleSignReview} />
        </Card>
      </If>

      <If when={reviewError()}>
        {(err) => (
          <Card>
            <Text style={{ color: palette().negative, fontWeight: "600" }}>{err()}</Text>
          </Card>
        )}
      </If>

      <If when={signedOutput()}>
        {(out) => (
          <Card>
            <Text style={{ color: palette().positive, fontWeight: "600" }}>{out()}</Text>
          </Card>
        )}
      </If>
    </View>
  );
}
