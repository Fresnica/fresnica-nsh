import { Text, View, computed, signal } from "nsh";
import { Button } from "nsh/base";
import { t, tFmt } from "../i18n";
import type { ContactRecord, PaymentMemoType, PaymentReview } from "../types";
import { validateContactMemo } from "../core/history/historyMemoValidation";
import { appTheme } from "../state/wallet";
import { AccountAvatar, AppIcon, BottomSheet, GroupedCard, SearchBar, SegmentedControl, hapticLight } from "./components";

export type SendPartyOption = {
  id: string;
  name: string;
  address: string;
  memo?: string | null;
  memoType?: PaymentMemoType;
};

export function contactMemoType(contact: Pick<ContactRecord, "memo" | "memo_type">): PaymentMemoType {
  return contact.memo_type ?? (contact.memo ? "text" : "none");
}

export function memoLabel(kind: PaymentMemoType, value: string): string {
  return kind === "text" ? t("send.picker.memo", { value })
    : `${tFmt(`send.memo.type.${kind}`)}: ${value}`;
}

// The exact prepared review, not the editable Send form or formatted memo
// summary, is the only source for a new contact created from review.
export function contactFromPaymentReview(review: PaymentReview): { address: string; memoType: PaymentMemoType; memo: string } | null {
  const type = review.memoType ?? "none";
  const value = review.memoValue ?? "";
  if (!/^(?:G[A-Z2-7]{55}|M[A-Z2-7]{68})$/.test(review.destination)) return null;
  if (type === "none") {
    if (value || review.memo) return null;
    return { address: review.destination, memoType: "none", memo: "" };
  }
  try {
    const memo = validateContactMemo({ type, value });
    return memo ? { address: review.destination, memoType: memo.type, memo: memo.value } : null;
  } catch { return null; }
}

export function contactMatchesReview(contact: ContactRecord, review: NonNullable<ReturnType<typeof contactFromPaymentReview>>): boolean {
  return contact.address === review.address && contactMemoType(contact) === review.memoType &&
    (contact.memo ?? "") === review.memo;
}

type PickerTab = "contacts" | "wallets";

export function partyAddressLabels(options: readonly SendPartyOption[]): ReadonlyMap<string, string> {
  const first = new Map<string, string>();
  const ambiguous = new Set<string>();
  const preview = (address: string) => address.length > 9 ? address.slice(0, 4) + "…" + address.slice(-4) : address;
  for (const { address } of options) {
    const short = preview(address);
    const prior = first.get(short);
    if (prior && prior !== address) ambiguous.add(short);
    first.set(short, address);
  }
  return new Map(options.map(({ address }) => {
    const short = preview(address);
    return [address, ambiguous.has(short) ? address : short];
  }));
}

export function SendAccountPicker(props: {
  title: string;
  wallets: readonly SendPartyOption[];
  contacts?: readonly SendPartyOption[];
  selected?: string;
  onSelect: (tab: PickerTab, option: SendPartyOption) => void;
  onClose: () => void;
}) {
  const tab = signal<PickerTab>(props.contacts ? "contacts" : "wallets");
  const query = signal("");
  const rows = computed(() => (tab() === "contacts" ? props.contacts ?? [] : props.wallets).filter(option => {
    const search = query().trim().toLowerCase();
    return [option.name, option.address, option.memo].some(value => value?.toLowerCase().includes(search));
  }));
  const labels = computed(() => partyAddressLabels([...(props.contacts ?? []), ...props.wallets]));
  const choose = (option: SendPartyOption) => {
    const group = tab();
    const live = (group === "contacts" ? props.contacts : props.wallets)?.find(candidate =>
      candidate.id === option.id && candidate.address === option.address && candidate.memo === option.memo && candidate.memoType === option.memoType);
    if (!live) return;
    hapticLight();
    props.onSelect(group, live);
  };

  return (
    <BottomSheet open={true} title={props.title} onClose={props.onClose}>
      <View style={{ gap: 8 }}>
        <SearchBar value={query()} onChange={value => query.set(value)}
          placeholder={t(props.contacts ? "settings.searchContacts" : "common.search")} />
        <If when={props.contacts !== undefined}>
          <SegmentedControl<PickerTab>
            options={[
              { id: "contacts", label: t("settings.addressBook") },
              { id: "wallets", label: t("send.picker.wallets") },
            ]}
            selected={tab()}
            onSelect={next => tab.set(next)}
          />
        </If>
        <If when={rows().length > 0} else={
          <Text style={{ color: appTheme().colors.textSecondary, paddingVertical: 12 }}>
            {t(query().trim() ? "send.picker.noResults" : tab() === "contacts" ? "settings.noContacts" : "settings.noAccountsTitle")}
          </Text>
        }>
          <GroupedCard>
            <Each of={rows()} key={option => tab() + ":" + option.id}>
              {(row, index) => {
                const selected = () => tab() === "wallets" && props.selected === row().id;
                const address = () => labels().get(row().address) ?? row().address;
                return (
                  <Button accessibilityLabel={[row().name, row().address, row().memo ? memoLabel(row().memoType ?? "text", row().memo!) : undefined].filter(Boolean).join(", ")}
                    accessibilityState={{ selected: selected() }}
                    onPress={() => choose(row())}
                    style={{
                      minHeight: 52, paddingHorizontal: 12, paddingVertical: 7, gap: 10,
                      flexDirection: "row", alignItems: "center",
                      borderBottomWidth: index() + 1 < rows().length ? 1 : 0,
                      borderBottomColor: appTheme().colors.separatorSubtle,
                      backgroundColor: selected() ? appTheme().colors.actionPrimarySubtle : appTheme().colors.surface,
                    }}>
                    <AccountAvatar address={row().address} size={32} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ color: appTheme().colors.textPrimary, fontSize: 14, fontWeight: "600", numberOfLines: 1 }}>{row().name}</Text>
                      <Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>
                        {address() === row().address && address().length > 20
                          ? address().match(/.{1,20}/g)?.join("\n") : address()}
                      </Text>
                      <If when={row().memo}>
                        {(value) => <Text style={{ color: appTheme().colors.textSecondary, fontSize: 12 }}>
                          {memoLabel(row().memoType ?? "text", value())}
                        </Text>}
                      </If>
                    </View>
                    <If when={selected()}><AppIcon name="check" size={16} color={appTheme().colors.actionPrimary} /></If>
                  </Button>
                );
              }}
            </Each>
          </GroupedCard>
        </If>
      </View>
    </BottomSheet>
  );
}
