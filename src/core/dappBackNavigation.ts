import type { BackProgressEvent } from "nsh/mobile";

export function createDappBackNavigation() {
  let committedEdge: BackProgressEvent["edge"];
  return {
    record(event: BackProgressEvent) {
      // The NSH Android host emits "end" immediately before "press" only
      // for a committed system gesture. Button Back has no gesture event.
      if (event.phase === "end") committedEdge = event.edge;
      if (event.phase === "start" || event.phase === "cancel") committedEdge = undefined;
    },
    consume(canGoBack: boolean, canGoForward: boolean): "forward" | "back" | "close" | "stay" {
      const edge = committedEdge;
      committedEdge = undefined;
      if (edge === "right") return canGoForward ? "forward" : "stay";
      return canGoBack ? "back" : "close";
    },
  };
}
