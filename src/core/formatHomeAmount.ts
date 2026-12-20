// Thin wrapper over verbatim ref-mobile/src/features/home/formatHomeAmount.ts
import { formatHomeAmount as refFormatHomeAmount } from "./ref/formatHomeAmount";

export { refFormatHomeAmount };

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
  const normalized = (intRaw.replace(/^0+(?=\d)/, "") || "0") + (fraction ? `.${fraction}` : "");
  const formatted = refFormatHomeAmount(normalized);
  const out = useSeparators ? formatted : formatted.replace(/,/g, "");
  return neg ? `-${out}` : out;
}
