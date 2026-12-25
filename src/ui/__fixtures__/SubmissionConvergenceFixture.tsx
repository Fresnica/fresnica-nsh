import { cleanup,mount,signal,Text,View } from "nsh";
import { FresnicaButton } from "../components";
import { createLedgerReadRuntime } from "../../core/ledgerRead/LedgerReadRuntime";
import { createLedgerReadInvalidationStore } from "../../core/ledgerRead/LedgerReadInvalidationStore";
import { createNodeReadSession } from "../../core/ledgerRead/createNodeReadSession";
import { startPostSubmitReadConvergence, type LedgerObservation } from "../../core/submission/startPostSubmitReadConvergence";
import type { SubmissionJournalRow } from "../../core/submission/journal";

const A="GDLVVGABQKYQVN6VJP7NHSLEA45A5YLS6PNKMIZFV4BBU2HXA5IRVHUR";
const B="GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
const H="a".repeat(64);
function Fixture(){
  const reads=signal(0),checks=signal(0),complete=signal("none"),phase=signal("checking");
  const readTimes=signal<number[]>([]), revisions=signal(0);
  const runtime=createLedgerReadRuntime(),invalidation=createLedgerReadInvalidationStore();
  const node=createNodeReadSession({endpoint:"https://fixture.example",networkPassphrase:"test",runtime,
    probe:async()=> "test",random:()=>1,onState:s=>phase.set(s.phase)});
  let row:SubmissionJournalRow={network:"testnet",account:A,tx_hash:H,kind:"payment",submitted_at:new Date().toISOString(),state:"uncertain"};
  let address=A,hidden=false,held=false,observed=false,balanceLedger=40,startedAt=0;
  let release:(()=>void)|undefined;
  const stop=startPostSubmitReadConvergence({
    networkId:"testnet",node,runtime,invalidation,
    pending:{get:(network,source,hash)=>row.network===network&&row.account===source&&row.tx_hash===hash?row:undefined},
    coordinator:{async reconcile(){checks.set(checks()+1);}},
    getAccount:id=>id==="A"?{id,address,networkId:"testnet",identityKind:"classic",hidden}:undefined,
    async read(_account,current){
      reads.set(reads()+1);readTimes.set([...readTimes(),Math.round(performance.now()-startedAt)]);
      const snapshot:LedgerObservation={balances:{status:"active",lastModifiedLedger:balanceLedger},
        history:{status:"active",hashes:observed?[H]:[]}};
      if(held)await new Promise<void>(resolve=>release=resolve);
      return current()?snapshot:undefined;
    },
    onComplete:value=>complete.set(value),
  });
  const unsubscribe=invalidation.subscribe(()=>revisions.set(invalidation.getRevision("testnet","A")));
  cleanup(()=>{stop();unsubscribe();node.close();});
  const announce=()=>invalidation.invalidate({networkId:"testnet",accountId:"A",transactionHash:H});
  return <View>
    <Text>{`Phase ${phase()}`}</Text>
    <Text>{`Reads ${reads()}`}</Text><Text>{`Checks ${checks()}`}</Text>
    <Text>{`Complete ${complete()}`}</Text><Text>{`Times ${readTimes().join(",")}`}</Text>
    <Text>{`Revision ${revisions()}`}</Text>
    <FresnicaButton label="Announce" onPress={()=>{startedAt=performance.now();announce();}}/>
    <FresnicaButton label="Duplicate" onPress={announce}/>
    <FresnicaButton label="Other network" onPress={()=>invalidation.invalidate({networkId:"mainnet",accountId:"A",transactionHash:H})}/>
    <FresnicaButton label="Confirm" onPress={()=>{row={...row,state:"confirmed",ledger:50};}}/>
    <FresnicaButton label="Reject" onPress={()=>{row={...row,state:"rejected",ledger:50};}}/>
    <FresnicaButton label="History observed" onPress={()=>{observed=true;}}/>
    <FresnicaButton label="Balance observed" onPress={()=>{balanceLedger=50;}}/>
    <FresnicaButton label="Pause" onPress={()=>runtime.update({foreground:false,connectivity:"online"})}/>
    <FresnicaButton label="Resume" onPress={()=>runtime.update({foreground:true,connectivity:"online"})}/>
    <FresnicaButton label="Hold" onPress={()=>{held=true;}}/>
    <FresnicaButton label="Release" onPress={()=>{held=false;release?.();}}/>
    <FresnicaButton label="Replace address" onPress={()=>{address=B;}}/>
    <FresnicaButton label="Hide" onPress={()=>{hidden=true;}}/>
    <FresnicaButton label="Switch node" onPress={()=>node.replaceEndpoint("https://other.example")}/>
  </View>;
}
mount(()=> <Fixture/>);
