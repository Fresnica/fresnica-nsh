import { expect, test } from "nsh/test";
import { createDappBackNavigation } from "./dappBackNavigation";

test("dApp committed system edges and ordinary Back keep separate history semantics", () => {
  const back = createDappBackNavigation();
  back.record({ phase: "start", progress: 0, edge: "right" });
  back.record({ phase: "end", progress: 1, edge: "right" });
  expect(back.consume(true, true)).toBe("forward");
  // A later ordinary Back must not reuse the preceding edge.
  expect(back.consume(true, true)).toBe("back");
  back.record({ phase: "end", progress: 1, edge: "right" });
  expect(back.consume(true, false)).toBe("stay");
  back.record({ phase: "end", progress: 1, edge: "left" });
  expect(back.consume(true, true)).toBe("back");
  back.record({ phase: "end", progress: 1, edge: "left" });
  expect(back.consume(false, true)).toBe("close");
  back.record({ phase: "start", progress: 0, edge: "right" });
  back.record({ phase: "cancel", progress: 0.6, edge: "right" });
  expect(back.consume(false, true)).toBe("close");
});
