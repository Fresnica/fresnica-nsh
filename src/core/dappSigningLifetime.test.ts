import { expect, test } from "nsh/test";
import { createDappSigningLifetime } from "./dappSigningLifetime";

test("dApp signing lifetime keeps one current attempt and isolates new review ownership", () => {
  const life = createDappSigningLifetime();
  const a = {};
  const b = {};
  let request: object | null = a;
  const old = life.attempt(() => request === a)!;
  expect(old.isCurrent()).toBe(true);
  expect(life.attempt(() => true)).toBe(null);
  life.retire();
  request = b;
  const fresh = life.attempt(() => request === b)!;
  old.finish();
  expect(old.signal.aborted).toBe(true);
  expect(old.isCurrent()).toBe(false);
  expect(fresh.isCurrent()).toBe(true);
  expect(life.attempt(() => true)).toBe(null);
});

test("dApp signing lifetime drops late preflight and auth results after retire or scope change", () => {
  const life = createDappSigningLifetime();
  let current = true;
  const preflight = life.capture(() => current);
  const beforeLock = life.attempt(() => current)!;
  expect(preflight()).toBe(true);
  current = false;
  expect(beforeLock.isCurrent()).toBe(false);
  life.retire();
  current = true;
  expect(preflight()).toBe(false);
  expect(beforeLock.isCurrent()).toBe(false);
});

test("dApp signing lifetime suppresses an old completion without losing the next one", async () => {
  const life = createDappSigningLifetime();
  let completeOld!: (value: string) => void;
  const outgoing: string[] = [];
  const old = life.attempt(() => true)!;
  const oldResult = new Promise<string>((resolve) => { completeOld = resolve; });
  const oldWork = oldResult.then((value) => { if (old.isCurrent()) outgoing.push(value); });
  life.retire();
  const next = life.attempt(() => true)!;
  completeOld("retired");
  await oldWork;
  if (next.isCurrent()) outgoing.push("current");
  expect(outgoing).toEqual(["current"]);
});
