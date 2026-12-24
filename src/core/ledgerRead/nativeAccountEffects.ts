import type { AccountEffectsPort, EffectStreamFailure } from "./AccountEffects";
import { NodeReadError, type NodeReadFailure } from "./NodeReadError";

type NativeError = { ok:false; kind:NodeReadFailure; retryAfterMs?:number };
type NativeResult<T> = { ok:true } & T | NativeError;
type NativeEffect = {kind:"open"|"effect"|"failure";token?:string;reason?:EffectStreamFailure;failureKind?:NodeReadFailure;retryAfterMs?:number};
export interface NativeLedgerTransport {
  probeLedgerNode(network:string, endpoint:string):Promise<string>;
  latestAccountEffect(network:string, endpoint:string, address:string):Promise<string>;
  confirmMissingAccount(network:string, endpoint:string, address:string):Promise<string>;
  startAccountEffects(network:string, endpoint:string, address:string, cursor:string):string;
  drainAccountEffects(id:string):string;
  stopAccountEffects(id:string):boolean;
  retireLedgerReads():boolean;
}
export function decodeNodeResult<T>(raw:string): T {
  let response: NativeResult<T>;
  try { response = JSON.parse(raw); } catch { throw new NodeReadError("protocol"); }
  if (!response || typeof response !== "object") throw new NodeReadError("protocol");
  if (response.ok === false) throw new NodeReadError(response.kind,response.retryAfterMs);
  if (response.ok !== true) throw new NodeReadError("protocol");
  return response;
}
const kinds = new Set<NodeReadFailure>(["timeout","rate-limited","unavailable","wrong-network","protocol","request","paused","superseded","checking","cooldown"]);
export function nodeReadError(error:unknown): NodeReadError {
  if (error instanceof NodeReadError) return error;
  const message = String(error);
  const match = /node-read-([a-z-]+)(?:[;: ](?:retryAfterMs=)?([0-9]+))?/u.exec(message);
  const kind = match?.[1] as NodeReadFailure | undefined;
  return kind && kinds.has(kind) ? new NodeReadError(kind,match?.[2] ? Number(match[2]):undefined)
    : new NodeReadError("request");
}
function checkSignal(signal:AbortSignal) {
  if (signal.aborted) throw new NodeReadError("superseded");
}
export function nativeAccountEffects(bridge:NativeLedgerTransport, network:string, endpoint:string):AccountEffectsPort {
  return {
    async latest(address,signal) {
      checkSignal(signal);
      const data = decodeNodeResult<{token?:string|null;exists:boolean}>(await bridge.latestAccountEffect(network,endpoint,address));
      checkSignal(signal);
      return data.exists === false ? null : data.token ?? undefined;
    },
    open(input) {
      const id = bridge.startAccountEffects(network,endpoint,input.address,input.cursor ?? "");
      let stopped = false;
      let timer:ReturnType<typeof setTimeout>|undefined;
      const close = () => {
        if (stopped) return;
        stopped=true;
        if (timer !== undefined) clearTimeout(timer);
        try { bridge.stopAccountEffects(id); } catch {}
      };
      // This timer drains the bounded *local native SSE event queue*. It never
      // polls Horizon. The original state machine owns reconnect and REST polling.
      const drain = () => {
        if (stopped) return;
        try {
          const batch = JSON.parse(bridge.drainAccountEffects(id)) as {events:NativeEffect[];active?:boolean};
          if (!Array.isArray(batch.events)) throw new NodeReadError("protocol");
          if (batch.active===false) throw new NodeReadError("superseded");
          for (const event of batch.events) {
            if (stopped) return;
            if (event.kind === "open") input.onOpen();
            else if (event.kind === "effect" && typeof event.token === "string" && event.token.length && event.token.length <= 256) {
              input.onEffect(event.token);
            } else if (event.kind === "failure") {
              close();
              input.onFailure(event.reason ?? "failed",event.failureKind ? new NodeReadError(event.failureKind,event.retryAfterMs):undefined);
              return;
            } else throw new NodeReadError("protocol");
          }
        } catch (err) {
          close();input.onFailure("failed",nodeReadError(err));return;
        }
        if (!stopped) timer=setTimeout(drain,100);
      };
      timer=setTimeout(drain,0);
      return close;
    },
  };
}
