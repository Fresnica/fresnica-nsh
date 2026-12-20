// Direct pure-TS port of ref-mobile/src/features/home/formatHomeAmount.ts
export function formatHomeAmount(raw: string | number, useSeparators = true): string {
  const s =
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? raw.toFixed(7)
        : "0"
      : String(raw ?? "0").trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return s;
  const neg = s.startsWith("-");
  const unsigned = neg ? s.slice(1) : s;
  const [intRaw = "0", fraction = ""] = unsigned.split(".");
  const integer = intRaw.replace(/^0+(?=\d)/, "") || "0";
  const grouped = useSeparators ? integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : integer;
  const significant = fraction.replace(/0+$/, "");
  const body = significant ? `${grouped}.${significant}` : grouped;
  return neg ? `-${body}` : body;
}
