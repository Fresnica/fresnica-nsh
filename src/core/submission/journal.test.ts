import {expect,test} from "nsh/test";
import {createResultResolver, type SubmissionJournalRow} from "./journal";

test("Only the original account, network and hash resolve a mounted result",()=>{
  const resolve=createResultResolver();
  const row:SubmissionJournalRow={network:"testnet",account:"a",tx_hash:"h",state:"confirmed",ledger:12,kind:"payment",submitted_at:"now"};
  const read=(...rows:SubmissionJournalRow[])=>resolve(rows,"testnet","a","h");
  expect(read({...row,network:"mainnet"},{...row,account:"b"},{...row,tx_hash:"other"})).toBe(undefined);
  expect(read({...row,state:"uncertain"})).toBe(undefined);
  expect(read(row)?.ledger).toBe(12);
  expect(read()?.state).toBe("confirmed");
  expect(resolve([],"testnet","b","h")).toBe(undefined);
  expect(resolve([{...row,state:"rejected",account:"b"}],"testnet","b","h")?.state).toBe("rejected");
});
