// RN -> NSH port of ref-mobile/src/features/claimable/ClaimableScreen.tsx
// StyleSheet/Modal/FlatList replaced with inline theme styles, BottomSheet, Scroll, signal/computed/effect.
// Live predicate availability, summary, and timing reuse verbatim:
//   src/core/ref/{claimablePredicate,claimableTiming,claimPredicateSummary}.ts
import { Scroll, Text, View, computed, effect, signal } from "nsh";
import { t, tFmt } from "../i18n";
import { claimAvailability, parseClaimPredicate } from "../core/ref/claimablePredicate";
import { claimableTiming } from "../core/ref/claimableTiming";
import { claimPredicateSummary } from "../core/ref/claimPredicateSummary";
import type { HistoryClaimPredicate } from "../core/ref/historyTypes";
import { homeStack } from "../state/navigation";
import {
  appTheme,
  canUseBiometricTxSigning,
  claimableBalances,
  errorBanner,
  fetchClaimableBalances,
  formatDisplayAmount,
  network,
  prepareClaimBalanceOp,
  selectedWallet,
  shortAddress,
  statusBanner,
  submitCustomTxOp,
  submitCustomTxWithBiometrics,
} from "../state/wallet";
import type { ClaimableBalanceRecord } from "../types";
import {
  BottomSheet,
  FieldInput,
  FresnicaButton,
  GroupedCard,
  IconButton,
  ListRow,
  ReviewDetails,
  StateView,
  SubpageHeader,
} from "../ui/components";

function isWatchOnly(walletType: string | undefined): boolean {
  return Boolean(walletType && walletType.toLowerCase().includes("watch"));
}

function asHistoryPredicate(raw: unknown): HistoryClaimPredicate | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    "unconditional" in obj ||
    "and" in obj ||
    "or" in obj ||
    "not" in obj ||
    "abs_before" in obj ||
    "abs_before_epoch" in obj ||
    "rel_before" in obj
  ) {
    return raw as HistoryClaimPredicate;
  }
  return null;
}

interface ClaimRowInfo {
  statusKind: "claimable" | "locked" | "unclaimable" | "unknown";
  statusLabel: string;
  predicateText: string;
  timingText: string;
  claimBlocked: boolean;
}

function evaluateClaimRow(row: ClaimableBalanceRecord): ClaimRowInfo {
  const nowSec = Math.floor(Date.now() / 1000);
  const parsed = row.predicate !== undefined && row.predicate !== null ? parseClaimPredicate(row.predicate) : undefined;
  const availability = parsed ? claimAvailability(parsed, nowSec) : { kind: "unknown" as const };
  const statusLabel =
    availability.kind === "claimable"
      ? t("claimable.available")
      : availability.kind === "locked"
        ? t("claimable.locked")
        : availability.kind === "unclaimable"
          ? t("claimable.expired")
          : t("claimable.unknown");
  const histPred = asHistoryPredicate(row.predicate);
  let predicateText = "";
  if (histPred) {
    try {
      predicateText = claimPredicateSummary(histPred, tFmt);
    } catch {
      predicateText = "";
    }
  }
  const timing = claimableTiming(row.predicate, availability.nextAt);
  let timingText = "";
  if (timing) {
    const dt = new Date(timing.timestampMs).toISOString().replace("T", " ").slice(0, 16) + "Z";
    timingText =
      timing.kind === "cutoff"
        ? `Before ${dt}`
        : timing.kind === "start"
          ? `From ${dt}`
          : `Est. ${dt}`;
  }
  return {
    statusKind: availability.kind,
    statusLabel,
    predicateText,
    timingText,
    claimBlocked: availability.kind === "locked" || availability.kind === "unclaimable",
  };
}

export function ClaimableScreen() {
  const busy = signal(false);
  const selected = signal<ClaimableBalanceRecord | null>(null);
  const prepId = signal<string | null>(null);
  const prepSummary = signal("");
  const passcode = signal("");
  const claimError = signal<string | null>(null);
  const submitting = signal(false);

  const loadList = async () => {
    if (!selectedWallet()) return;
    busy.set(true);
    try {
      await fetchClaimableBalances();
    } catch (err) {
      errorBanner.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  let lastLoadedKey = "";
  effect(() => {
    const w = selectedWallet();
    const net = network();
    const key = w ? `${net}:${w.name}` : "";
    if (!key) {
      lastLoadedKey = "";
      return;
    }
    if (key !== lastLoadedKey) {
      lastLoadedKey = key;
      void Promise.resolve().then(() => loadList());
    }
  });

  const rows = computed(() => claimableBalances());
  const selectedInfo = computed(() => {
    const row = selected();
    return row ? evaluateClaimRow(row) : null;
  });

  const handleOpenClaim = async (row: ClaimableBalanceRecord) => {
    selected.set(row);
    prepId.set(null);
    prepSummary.set("");
    passcode.set("");
    claimError.set(null);
    const info = evaluateClaimRow(row);
    if (info.claimBlocked) {
      claimError.set(`Cannot claim yet: ${info.statusLabel}${info.timingText ? ` (${info.timingText})` : ""}`);
      return;
    }
    const w = selectedWallet();
    if (isWatchOnly(w?.walletType)) {
      claimError.set("Watch-only accounts cannot claim balances.");
      return;
    }
    try {
      const prepared = await prepareClaimBalanceOp(row.id);
      prepId.set(prepared.prepId);
      prepSummary.set(prepared.review.summary);
    } catch (err) {
      claimError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmitClaim = async () => {
    const pid = prepId();
    const row = selected();
    if (!pid || !row) return;
    if (!passcode().trim()) {
      claimError.set("Enter your wallet passcode");
      return;
    }
    submitting.set(true);
    claimError.set(null);
    try {
      await submitCustomTxOp(pid, passcode(), "claim-balance", `Claim ${row.amount} ${row.asset}`);
      statusBanner.set(`Claimed ${row.amount} ${row.asset}`);
      selected.set(null);
      prepId.set(null);
      passcode.set("");
      await loadList();
    } catch (err) {
      claimError.set(err instanceof Error ? err.message : String(err));
    } finally {
      submitting.set(false);
    }
  };

  const handleSubmitClaimBio = async () => {
    const pid = prepId();
    const row = selected();
    if (!pid || !row) return;
    submitting.set(true);
    claimError.set(null);
    try {
      await submitCustomTxWithBiometrics(pid, "claim-balance", `Claim ${row.amount} ${row.asset}`);
      statusBanner.set(`Claimed ${row.amount} ${row.asset}`);
      selected.set(null);
      prepId.set(null);
      await loadList();
    } catch (err) {
      claimError.set(err instanceof Error ? err.message : String(err));
    } finally {
      submitting.set(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: appTheme().colors.background }}>
      <SubpageHeader
        title="Claimable Balances"
        onBack={() => homeStack.pop()}
        trailing={
          <IconButton
            icon="refreshCw"
            accessibilityLabel="Refresh claimables"
            disabled={busy()}
            onPress={() => void loadList()}
          />
        }
      />

      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 16, paddingBottom: 28, gap: 14 }}>
          <If
            when={rows().length > 0}
            else={
              <StateView
                icon="clock"
                title={busy() ? "Loading claimables…" : "No claimable balances"}
                message="Pending incoming claimable balances for this account will appear here."
              />
            }
          >
            <GroupedCard>
              <Each of={rows()} key={(r) => r.id}>
                {(row) => {
                  const info = evaluateClaimRow(row());
                  const subParts = [info.statusLabel];
                  if (info.timingText) subParts.push(info.timingText);
                  else if (info.predicateText) subParts.push(info.predicateText);
                  if (row().sponsor) subParts.push(`Sponsor ${shortAddress(row().sponsor!)}`);
                  return (
                    <ListRow
                      title={`${formatDisplayAmount(row().amount)} ${row().asset}`}
                      subtitle={subParts.join(" · ")}
                      navigation={true}
                      onPress={() => void handleOpenClaim(row())}
                    />
                  );
                }}
              </Each>
            </GroupedCard>
          </If>
        </View>
      </Scroll>

      <BottomSheet
        open={selected() !== null}
        title="Claim Balance"
        onClose={() => {
          selected.set(null);
          prepId.set(null);
        }}
      >
        <If when={selected()}>
          {(row) => (
            <View style={{ gap: 12 }}>
              <ReviewDetails
                title="Claim Summary"
                rows={[
                  { label: "Amount", value: `${formatDisplayAmount(row().amount)} ${row().asset}` },
                  { label: "Status", value: selectedInfo()?.statusLabel ?? "—" },
                  ...(selectedInfo()?.predicateText
                    ? [{ label: "Condition", value: selectedInfo()!.predicateText }]
                    : []),
                  ...(selectedInfo()?.timingText
                    ? [{ label: "Timing", value: selectedInfo()!.timingText }]
                    : []),
                  { label: "Balance ID", value: `${row().id.slice(0, 14)}…` },
                  { label: "Sponsor", value: row().sponsor ? shortAddress(row().sponsor!) : "—" },
                  ...(prepSummary() ? [{ label: "Operation", value: prepSummary() }] : []),
                ]}
              />
              <If when={claimError()}>
                {(err) => (
                  <Text style={{ fontSize: 12, color: appTheme().colors.negative }}>{err()}</Text>
                )}
              </If>
              <If when={!isWatchOnly(selectedWallet()?.walletType) && !selectedInfo()?.claimBlocked}>
                <FieldInput
                  label="Wallet passcode"
                  placeholder="Enter wallet passcode"
                  value={passcode()}
                  masked={true}
                  onChange={(v) => passcode.set(v)}
                />
                <FresnicaButton
                  label="Sign & Claim"
                  disabled={submitting() || !prepId()}
                  onPress={() => void handleSubmitClaim()}
                />
                <If when={canUseBiometricTxSigning()}>
                  <FresnicaButton
                    label="Claim with Biometrics"
                    variant="secondary"
                    disabled={submitting() || !prepId()}
                    onPress={() => void handleSubmitClaimBio()}
                  />
                </If>
              </If>
            </View>
          )}
        </If>
      </BottomSheet>
    </View>
  );
}
