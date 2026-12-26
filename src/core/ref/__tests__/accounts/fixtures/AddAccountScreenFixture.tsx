import { View, Text, mount, signal } from "nsh";
import { Button } from "nsh/base";
import { AddAccountScreen } from "../../../features/accounts/AddAccountScreen";
import { InMemoryAccountSignerRepository } from "../../../platform/persistence/memory/InMemoryAccountSignerRepository";
import type { FresnicaSdkPort } from "../../../capabilities/ports/FresnicaSdkPort";
import type { OnboardingProvisioningDependencies } from "../../../features/onboarding/runOnboardingProvisioning";

const now = new Date(0);
const WATCH_ADDR = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SRC_ADDR = "GAAA" + "B".repeat(52);
const DERIVED_ADDR = "GCCC" + "D".repeat(52);
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

let failReadyOnce = false;

export function AddAccountScreenFixture() {
  const modeKey = signal(0);
  const withUpgrade = signal(false);
  const readyCalls = signal<string[]>([]);
  const persistedCalls = signal(0);
  const watchCalls = signal(0);
  const cancelCalls = signal(0);
  const genCalls = signal(0);
  const deriveCalls = signal(0);
  const importCalls = signal(0);

  const makeDeps = (opts: { existing: boolean; withMnemonicSource: boolean }) => {
    const repo = new InMemoryAccountSignerRepository();
    if (opts.existing) {
      repo.createAccountWithSigner({
        account: {
          id: "src-acc", address: SRC_ADDR, identityKind: "classic", networkId: "stellar-testnet",
          label: "RootHD", sortOrder: 0, hidden: false, createdAt: now, updatedAt: now,
        },
        signer: {
          id: "src-sig", publicKey: SRC_ADDR, kind: "protected-software",
          recoveryKind: opts.withMnemonicSource ? "mnemonic" : "secret",
          backupState: opts.withMnemonicSource ? "confirmed" : "not-required",
          envelopeJson: "env-src-1", createdAt: now, updatedAt: now,
        },
        attachedAt: now,
      });
    }
    let seq = 0;
    const sdk = {
      parseAccount: async (address: string) => ({ kind: "classic" as const, address, publicKey: address }),
      verifyProtectedSignerPassphrase: async (input: { appPassphrase: string }) => input.appPassphrase === "valid-pass-12345",
      protectSecret: async () => { importCalls.set(importCalls() + 1); return { signerPublicKey: WATCH_ADDR, envelopeJson: "env-imp-s" }; },
      protectMnemonic: async () => { importCalls.set(importCalls() + 1); return { signerPublicKey: WATCH_ADDR, envelopeJson: "env-imp-m" }; },
      deriveMnemonicSigner: async () => { deriveCalls.set(deriveCalls() + 1); return { signerPublicKey: DERIVED_ADDR, envelopeJson: "env-der-1" }; },
      generateMnemonic: async (req: { language: string; index: number; strength: number }) => {
        genCalls.set(genCalls() + 1);
        return {
          signer: { signerPublicKey: `GGEN${genCalls()}`, envelopeJson: `env-gen-${genCalls()}` },
          mnemonic: MNEMONIC,
          language: req.language,
          index: req.index,
        };
      },
    } as unknown as FresnicaSdkPort;
    const deps: OnboardingProvisioningDependencies = {
      networkId: "stellar-testnet",
      repository: repo,
      sdk,
      createId: (kind) => `${kind ?? "id"}-${++seq}`,
      now: () => now,
    };
    return { deps, repo };
  };

  const cur = signal(makeDeps({ existing: true, withMnemonicSource: true }));
  const rebuild = (ex: boolean, hd: boolean, upg: boolean) => {
    withUpgrade.set(upg);
    readyCalls.set([]);
    persistedCalls.set(0);
    watchCalls.set(0);
    cancelCalls.set(0);
    genCalls.set(0);
    deriveCalls.set(0);
    importCalls.set(0);
    failReadyOnce = false;
    cur.set(makeDeps({ existing: ex, withMnemonicSource: hd }));
    modeKey.set(modeKey() + 1);
  };

  return (
    <View style={{ flex: 1, gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Button onPress={() => rebuild(true, true, false)}><Text>Mode Existing</Text></Button>
        <Button onPress={() => rebuild(true, false, false)}><Text>Mode NoHD</Text></Button>
        <Button onPress={() => rebuild(false, false, false)}><Text>Mode FirstRun</Text></Button>
        <Button onPress={() => rebuild(true, true, true)}><Text>Mode Upgrade</Text></Button>
        <Button onPress={() => {
          const s = cur().repo.getSigner("src-sig");
          if (s) cur().repo.replaceProtection([s], [{ id: s.id, protectedSigner: { signerPublicKey: s.publicKey, envelopeJson: "env-rotated" } }], now);
        }}><Text>Rotate Source</Text></Button>
        <Button onPress={() => { failReadyOnce = true; }}><Text>Arm ReadyFail</Text></Button>
      </View>
      <Text>{`READY:${readyCalls().join(",")};PERS:${persistedCalls()};WATCH:${watchCalls()};CANCEL:${cancelCalls()};GEN:${genCalls()};DER:${deriveCalls()};IMP:${importCalls()}`}</Text>
      <Each of={[modeKey()]} key={(k) => String(k)}>
        {() => (
          <AddAccountScreen
            dependencies={cur().deps}
            watchOnlyUpgradeTarget={withUpgrade() ? { id: "missing", networkId: "stellar-testnet", address: WATCH_ADDR } : undefined}
            onAccountPersisted={() => { persistedCalls.set(persistedCalls() + 1); }}
            onWatchOnlyComplete={() => { watchCalls.set(watchCalls() + 1); }}
            onCancel={() => { cancelCalls.set(cancelCalls() + 1); }}
            onCreatedAccountReady={async (id) => {
              readyCalls.set([...readyCalls(), id]);
              if (failReadyOnce) {
                failReadyOnce = false;
                throw new Error("select-failed");
              }
            }}
          />
        )}
      </Each>
    </View>
  );
}

mount(() => <AddAccountScreenFixture />);
