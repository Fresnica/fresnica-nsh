// Public metadata adapter for the Rust-owned durable submit journal. The
// signed envelope and all compare/write decisions stay in native storage.
export type SubmissionState = "submitting" | "uncertain" | "confirmed" | "rejected";
export interface SubmissionJournalRow {
  network: string;
  account: string;
  tx_hash: string;
  kind: string;
  submitted_at: string;
  updated_at?: string;
  state: SubmissionState;
  ledger?: number | null;
  result_code?: string | null;
  original_hash?: string | null;
  fee_bump_eligible?: boolean;
  fee_bump_in_flight?: boolean;
}
export const blockingSubmission = (row: SubmissionJournalRow) => row.state === "submitting" || row.state === "uncertain";
const states:readonly string[] = ["submitting","uncertain","confirmed","rejected"];
export function validSubmission(row:unknown,network:string):row is SubmissionJournalRow {
  if(!row || typeof row!=="object")return false;
  const r=row as SubmissionJournalRow;
  return r.network===network && typeof r.account==="string" && /^G[A-Z2-7]{55}$/.test(r.account) &&
    typeof r.tx_hash==="string" && /^[0-9a-f]{64}$/.test(r.tx_hash) && states.includes(r.state) &&
    typeof r.kind==="string" && typeof r.submitted_at==="string" &&
    (r.ledger==null || Number.isSafeInteger(r.ledger) && r.ledger>=0);
}
export function decodeJournal(raw:string,network:string):SubmissionJournalRow[] {
  const rows:unknown=JSON.parse(raw);
  if(!Array.isArray(rows))throw new Error("invalid-submission-journal");
  // A legacy malformed row is not an authority for a native read or for a
  // terminal UI result. Native still owns protection/deletion decisions.
  return rows.filter(row=>validSubmission(row,network));
}
export function journalRow(rows:readonly SubmissionJournalRow[],network:string,address:string,hash:string) {
  return rows.find(row=>row.network===network && row.account===address && row.tx_hash===hash);
}

// A result card outlives refreshes and journal pruning. Only a terminal
// observation belonging to the original submission can replace uncertainty.
export function createResultResolver() {
  let terminal: SubmissionJournalRow | undefined;
  return (rows:readonly SubmissionJournalRow[],network?:string,account?:string,hash?:string)=>{
    if(!network || !account || !hash)return undefined;
    const row=journalRow(rows,network,account,hash);
    if(row && !blockingSubmission(row))terminal=row;
    if(terminal && terminal.network===network && terminal.account===account && terminal.tx_hash===hash)return terminal;
    return undefined;
  };
}
