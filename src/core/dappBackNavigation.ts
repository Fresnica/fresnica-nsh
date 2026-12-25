import type { BackProgressEvent } from "nsh/mobile";

export function createDappBackNavigation() {
  let committedEdge: BackProgressEvent["edge"];
  let activeEdge: BackProgressEvent["edge"];
  return {
    record(event: BackProgressEvent) {
      // The NSH Android host emits "end" immediately before "press" only
      // for a committed system gesture. Button Back has no gesture event.
      if (event.phase === "start") { committedEdge=undefined;activeEdge=event.edge; }
      if (event.phase === "move" && activeEdge===undefined) activeEdge=event.edge;
      if (event.phase === "end") {
        // Some Android hosts omit edge on end; use the native start/move
        // edge only from the same gesture, never infer from touch coordinates.
        committedEdge=event.edge??activeEdge;activeEdge=undefined;
      }
      if (event.phase === "cancel") { committedEdge=undefined;activeEdge=undefined; }
    },
    consume(canGoBack: boolean, canGoForward: boolean): "forward" | "back" | "close" | "stay" {
      const edge = committedEdge;
      committedEdge = undefined;activeEdge=undefined;
      if (edge === "right") return canGoForward ? "forward" : "stay";
      return canGoBack ? "back" : "close";
    },
  };
}
