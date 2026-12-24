import { NodeReadError } from "./NodeReadError";

export type LedgerScope = Readonly<{ network: string; wallet: string; address: string; endpoint: string }>;
export const ledgerScopeKey = (s: LedgerScope | null): string => s ? JSON.stringify([s.network,s.wallet,s.address,s.endpoint]) : "";
export const ledgerAccountId = (s: LedgerScope): string => JSON.stringify([s.wallet,s.address]);
export type LedgerResource = "balance" | "history" | "offers" | "claimable" | "pools" | "catalog" | "contract" | "orderbook" | "trades";
export type ReadTicket = Readonly<{scope: LedgerScope; key:string; resource:string; serial:number; generation:number; signal:AbortSignal}>;

// A request can own only one resource version of the exact current scope.
// Retire is synchronous, so neither a cancelled result nor an old finally()
// is allowed to mutate a later account, node or request's UI.
export function createReadOwnership() {
  let scope: LedgerScope | null = null;
  let generation = 0, serial = 0;
  const latest = new Map<string,{serial:number;controller:AbortController}>();
  const retire = () => {
    generation += 1;
    for (const entry of latest.values()) entry.controller.abort();
    latest.clear();
  };
  function transition(next: LedgerScope | null) {
    if (ledgerScopeKey(scope) === ledgerScopeKey(next)) return false;
    retire();
    scope = next ? Object.freeze({...next}) : null;
    return true;
  }
  function begin(resource: string, target: LedgerScope): ReadTicket {
    if (!scope || ledgerScopeKey(scope) !== ledgerScopeKey(target)) throw new NodeReadError("superseded");
    latest.get(resource)?.controller.abort();
    const controller = new AbortController();
    const n = ++serial;
    latest.set(resource,{serial:n,controller});
    return Object.freeze({scope, key:ledgerScopeKey(scope),resource,serial:n,generation,signal:controller.signal});
  }
  function owned(ticket: ReadTicket) {
    return ticket.generation === generation && ticket.key === ledgerScopeKey(scope) &&
      latest.get(ticket.resource)?.serial === ticket.serial && !ticket.signal.aborted;
  }
  function finish(ticket: ReadTicket) {
    if (!owned(ticket)) return false;
    latest.delete(ticket.resource);
    return true;
  }
  function assertOwned(ticket: ReadTicket) { if (!owned(ticket)) throw new NodeReadError("superseded"); }
  return { transition, retire, begin, owned, finish, assertOwned, scope:()=>scope,
    isReading:(resource?:string)=>resource ? latest.has(resource):latest.size > 0 };
}
