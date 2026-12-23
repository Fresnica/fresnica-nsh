import { expect, test } from "nsh/test";
import { activityRowsForScope, recordScopedSubmission } from "./activityScope";

const first = { network: "testnet", account: "account-a" };
const second = { network: "testnet", account: "account-b" };
const otherNetwork = { network: "mainnet", account: "account-a" };
const entry = { id: "first", kind: "payment", status: "submitted", summary: "", hash: "shared", ledger: 542 };

test("Activity hides rows from other accounts and networks, including when no wallet is selected", () => {
  const rows = [first, second, otherNetwork];
  expect(activityRowsForScope(rows, first)).toEqual([first]);
  expect(activityRowsForScope(rows, second)).toEqual([second]);
  expect(activityRowsForScope(rows, otherNetwork)).toEqual([otherNetwork]);
  expect(activityRowsForScope(rows, null)).toEqual([]);
});

test("late or identical transaction identifiers never overwrite another wallet's local history", () => {
  const terminal = recordScopedSubmission([], first, entry);
  const pending = { ...entry, id: "other", ledger: undefined };
  const both = recordScopedSubmission(terminal, otherNetwork, pending);
  expect(activityRowsForScope(both, first)[0]?.ledger).toBe(542);
  expect(activityRowsForScope(both, otherNetwork)[0]?.id).toBe("other");
  expect(recordScopedSubmission(both, first, pending)).toEqual(both);
  expect(recordScopedSubmission(both, null, pending)).toEqual(both);
});
