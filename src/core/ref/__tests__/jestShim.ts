let __mockCallOrderSeq = 0;
// Thin Jest compatibility shim over nsh/test for verbatim ref-mobile pure-TS unit tests.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe as nshDescribe,
  expect as nshExpect,
  test as nshTest,
} from "nsh/test";

export { afterAll, afterEach, beforeAll, beforeEach };

function formatDescribeTitle(template: string, row: unknown): string {
  if (row && typeof row === "object" && !Array.isArray(row)) {
    return template.replace(/\$([A-Za-z_$][A-Za-z0-9_$]*)/g, (_, key) =>
      String((row as Record<string, unknown>)[key]),
    );
  }
  return formatTitle(template, row);
}

export const describe = Object.assign(
  (name: string, fn: () => void) => nshDescribe(name, fn),
  {
    each(rows: readonly any[]) {
      return (title: string, fn: (...args: any[]) => void) => {
        for (const row of rows) {
          nshDescribe(formatDescribeTitle(title, row), () => {
            if (Array.isArray(row)) fn(...row);
            else fn(row);
          });
        }
      };
    },
  },
);

// Ensure performance.now exists for spyOn(performance, "now") inside QuickJS/nsh test
const g = globalThis as { performance?: { now: () => number } };
if (!g.performance || typeof g.performance.now !== "function") {
  g.performance = { now: () => Date.now() };
}

function formatTitle(template: string, row: unknown): string {
  const args = Array.isArray(row) ? row : [row];
  let idx = 0;
  return template.replace(/%[sdjf]/g, (spec) => {
    if (idx >= args.length) return spec;
    const val = args[idx++];
    if (spec === "%j") {
      try {
        return JSON.stringify(val);
      } catch {
        return String(val);
      }
    }
    return String(val);
  });
}

type TestFn = (name: string, fn: (...args: any[]) => unknown, timeout?: number) => void;
type EachTest = TestFn & {
  each: (rows: readonly any[]) => (title: string, fn: (...args: any[]) => unknown, timeout?: number) => void;
};

function makeTestFn(): EachTest {
  const fn = ((name: string, body: (...args: any[]) => unknown, timeout?: number) => {
    nshTest(name, body as () => void, timeout ?? null);
  }) as EachTest;
  fn.each = (rows: readonly any[]) => {
    return (title: string, body: (...args: any[]) => unknown, timeout?: number) => {
      for (const row of rows) {
        const formatted = formatTitle(title, row);
        if (Array.isArray(row)) {
          nshTest(formatted, () => body(...row), timeout ?? null);
        } else {
          nshTest(formatted, () => body(row), timeout ?? null);
        }
      }
    };
  };
  return fn;
}

export const test = makeTestFn();
export const it = makeTestFn();

export interface MockFn<T extends (...args: any[]) => any = (...args: any[]) => any> {
  (...args: Parameters<T>): ReturnType<T>;
  mock: {
    calls: any[][];
    invocationCallOrder: number[];
    results: Array<{ type: "return" | "throw"; value: any }>;
  };
  mockReturnValue: (value: any) => MockFn<T>;
  mockReturnValueOnce: (value: any) => MockFn<T>;
  mockResolvedValue: (value: any) => MockFn<T>;
  mockResolvedValueOnce: (value: any) => MockFn<T>;
  mockRejectedValue: (value: any) => MockFn<T>;
  mockRejectedValueOnce: (value: any) => MockFn<T>;
  mockImplementation: (impl: (...args: any[]) => any) => MockFn<T>;
  mockImplementationOnce: (impl: (...args: any[]) => any) => MockFn<T>;
  mockClear: () => MockFn<T>;
  mockReset: () => MockFn<T>;
  mockRestore: () => void;
}

function createMockFn<R = any, A extends any[] = any[]>(
  defaultImpl?: (...args: A) => R,
): MockFn<(...args: A) => R> {
  let impl: ((...args: any[]) => any) | undefined = defaultImpl;
  let onceQueue: Array<(...args: any[]) => any> = [];
  const calls: any[][] = [];
  const invocationCallOrder: number[] = [];
  const results: Array<{ type: "return" | "throw"; value: any }> = [];

  const mockFn = function (...args: any[]) {
    calls.push(args);
    invocationCallOrder.push(++__mockCallOrderSeq);
    const active = onceQueue.length > 0 ? onceQueue.shift()! : impl;
    try {
      const value = active ? active(...args) : undefined;
      results.push({ type: "return", value });
      return value;
    } catch (err) {
      results.push({ type: "throw", value: err });
      throw err;
    }
  } as MockFn<(...args: A) => R>;

  mockFn.mock = { calls, results, invocationCallOrder };
  mockFn.mockReturnValue = (value: any) => {
    impl = () => value;
    return mockFn;
  };
  mockFn.mockReturnValueOnce = (value: any) => {
    onceQueue.push(() => value);
    return mockFn;
  };
  mockFn.mockResolvedValue = (value: any) => {
    impl = () => Promise.resolve(value);
    return mockFn;
  };
  mockFn.mockResolvedValueOnce = (value: any) => {
    onceQueue.push(() => Promise.resolve(value));
    return mockFn;
  };
  mockFn.mockRejectedValue = (value: any) => {
    impl = () => Promise.reject(value);
    return mockFn;
  };
  mockFn.mockRejectedValueOnce = (value: any) => {
    onceQueue.push(() => Promise.reject(value));
    return mockFn;
  };
  mockFn.mockImplementation = (next: (...args: any[]) => any) => {
    impl = next;
    return mockFn;
  };
  mockFn.mockImplementationOnce = (next: (...args: any[]) => any) => {
    onceQueue.push(next);
    return mockFn;
  };
  mockFn.mockClear = () => {
    calls.length = 0;
    invocationCallOrder.length = 0;
    results.length = 0;
    return mockFn;
  };
  mockFn.mockReset = () => {
    calls.length = 0;
    invocationCallOrder.length = 0;
    results.length = 0;
    onceQueue = [];
    impl = undefined;
    return mockFn;
  };
  mockFn.mockRestore = () => {};
  return mockFn;
}

let _realSetTimeout: typeof setTimeout | null = null;
let _realClearTimeout: typeof clearTimeout | null = null;
let _fakeNow = 0;
let _nextTimerId = 1;
const _fakeTimers = new Map<number, { fireAt: number; fn: () => void }>();

function useFakeTimers() {
  if (_realSetTimeout) return jest;
  _realSetTimeout = globalThis.setTimeout;
  _realClearTimeout = globalThis.clearTimeout;
  _fakeNow = 0;
  _fakeTimers.clear();
  (globalThis as any).setTimeout = (fn: (...args: any[]) => void, ms = 0, ...args: any[]) => {
    const id = _nextTimerId++;
    _fakeTimers.set(id, { fireAt: _fakeNow + Math.max(0, ms), fn: () => fn(...args) });
    return id;
  };
  (globalThis as any).clearTimeout = (id: any) => {
    _fakeTimers.delete(id);
  };
  return jest;
}

function useRealTimers() {
  if (!_realSetTimeout) return jest;
  (globalThis as any).setTimeout = _realSetTimeout;
  (globalThis as any).clearTimeout = _realClearTimeout;
  _realSetTimeout = null;
  _realClearTimeout = null;
  _fakeTimers.clear();
  return jest;
}

function advanceTimersByTime(ms: number) {
  const target = _fakeNow + Math.max(0, ms);
  while (true) {
    let nextId: number | null = null;
    let nextAt = Infinity;
    for (const [id, t] of _fakeTimers) {
      if (t.fireAt <= target && t.fireAt < nextAt) {
        nextId = id;
        nextAt = t.fireAt;
      }
    }
    if (nextId === null) break;
    const entry = _fakeTimers.get(nextId)!;
    _fakeTimers.delete(nextId);
    _fakeNow = entry.fireAt;
    entry.fn();
  }
  _fakeNow = target;
  return jest;
}

async function flushMicrotasks() {
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve();
  }
}

async function advanceTimersByTimeAsync(ms: number) {
  const target = _fakeNow + Math.max(0, ms);
  await flushMicrotasks();
  while (true) {
    let nextId: number | null = null;
    let nextAt = Infinity;
    for (const [id, t] of _fakeTimers) {
      if (t.fireAt <= target && t.fireAt < nextAt) {
        nextId = id;
        nextAt = t.fireAt;
      }
    }
    if (nextId === null) break;
    const entry = _fakeTimers.get(nextId)!;
    _fakeTimers.delete(nextId);
    _fakeNow = entry.fireAt;
    entry.fn();
    await flushMicrotasks();
  }
  _fakeNow = target;
  await flushMicrotasks();
  return jest;
}

export const jest = {
  fn: createMockFn,
  useFakeTimers,
  useRealTimers,
  advanceTimersByTime,
  advanceTimersByTimeAsync,
  getTimerCount: () => _fakeTimers.size,
  spyOn<T extends Record<string, any>, K extends keyof T>(
    target: T,
    prop: K,
  ): Omit<MockFn, 'mockRestore'> & { mockRestore: () => void } {
    const original = target[prop];
    const spy = createMockFn(
      typeof original === "function" ? (...args: any[]) => original.apply(target, args) : undefined,
    ) as Omit<MockFn, 'mockRestore'> & { mockRestore: () => void };
    const desc =
      Object.getOwnPropertyDescriptor(target, prop) ??
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target) ?? {}, prop);
    try {
      Object.defineProperty(target, prop, {
        value: spy,
        configurable: true,
        writable: true,
      });
      spy.mockRestore = () => {
        try {
          if (desc) Object.defineProperty(target, prop, desc);
          else delete (target as any)[prop];
        } catch {
          (target as any)[prop] = original;
        }
      };
    } catch {
      const targetName = target === (globalThis as any).performance ? "performance" : "";
      if (targetName === "performance") {
        const prevPerf = (globalThis as any).performance;
        const wrapped = Object.create(prevPerf);
        Object.defineProperty(wrapped, prop, { value: spy, configurable: true, writable: true });
        Object.defineProperty(globalThis, "performance", {
          value: wrapped,
          configurable: true,
          writable: true,
        });
        spy.mockRestore = () => {
          Object.defineProperty(globalThis, "performance", {
            value: prevPerf,
            configurable: true,
            writable: true,
          });
        };
      } else {
        throw new Error(`Cannot spyOn read-only property ${String(prop)}`);
      }
    }
    return spy;
  },
};

const OBJECT_CONTAINING = Symbol("objectContaining");
const EXPECT_ANY = Symbol("expectAny");

function deepEqual(a: any, b: any): boolean {
  if (b && typeof b === "object" && b[OBJECT_CONTAINING]) {
    const partial = b.expected;
    if (!a || typeof a !== "object") return false;
    return Object.keys(partial).every((k) => Object.prototype.hasOwnProperty.call(a, k) && deepEqual(a[k], partial[k]));
  }
  if (b && typeof b === "object" && b[EXPECT_ANY]) {
    const ctor = b.ctor;
    if (ctor === String) return typeof a === "string" || a instanceof String;
    if (ctor === Number) return typeof a === "number" || a instanceof Number;
    if (ctor === Boolean) return typeof a === "boolean" || a instanceof Boolean;
    if (ctor === Function) return typeof a === "function";
    return a instanceof ctor;
  }
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const ak = Object.keys(a).filter((k) => a[k] !== undefined);
  const bk = Object.keys(b).filter((k) => b[k] !== undefined);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

function getProp(obj: any, path: string | string[]): { found: boolean; value: any } {
  const parts = Array.isArray(path) ? path : path.split(".");
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return { found: false, value: undefined };
    }
    if (!(part in cur)) {
      return { found: false, value: undefined };
    }
    cur = cur[part];
  }
  return { found: true, value: cur };
}

function wrapExpect(actual: any, negated = false) {
  const base = negated ? nshExpect(actual).not : nshExpect(actual);
  const assertFlag = (ok: boolean, msg: string) => {
    const pass = negated ? !ok : ok;
    if (!pass) throw new Error(msg);
  };

  return {
    get not() {
      return wrapExpect(actual, !negated);
    },
    get resolves() {
      return {
        toBe: async (expected: unknown) => {
          const val = await actual;
          wrapExpect(val, negated).toBe(expected);
        },
        toBeUndefined: async () => {
          const val = await actual;
          wrapExpect(val, negated).toBeUndefined();
        },
        toBeDefined: async () => {
          const val = await actual;
          wrapExpect(val, negated).toBeDefined();
        },
        toBeNull: async () => {
          const val = await actual;
          wrapExpect(val, negated).toBeNull();
        },
        toEqual: async (expected: unknown) => {
          const val = await actual;
          wrapExpect(val, negated).toEqual(expected);
        },
        toMatchObject: async (subset: unknown) => {
          const val = await actual;
          wrapExpect(val, negated).toMatchObject(subset);
        },
      };
    },
    get rejects() {
      const expectRejected = async () => {
        try {
          await actual;
        } catch (err) {
          return err;
        }
        throw new Error("Expected promise to reject, but it resolved");
      };
      return {
        toBe: async (expected: unknown) => {
          const err = await expectRejected();
          if (!Object.is(err, expected)) {
            throw new Error(`Expected rejection to be ${String(expected)}, got ${String(err)}`);
          }
        },
        toEqual: async (expected: unknown) => {
          const err = await expectRejected();
          if (!deepEqual(err, expected)) {
            throw new Error(`Expected rejection to equal ${JSON.stringify(expected)}, got ${String(err)}`);
          }
        },
        toMatchObject: async (subset: unknown) => {
          const err = await expectRejected();
          base.rejects.toMatchObject?.(subset);
          if (!subset || typeof subset !== "object" || !err || typeof err !== "object") {
            throw new Error(`Expected rejection object matching ${JSON.stringify(subset)}, got ${String(err)}`);
          }
          for (const [k, v] of Object.entries(subset as Record<string, unknown>)) {
            if (!deepEqual((err as any)[k], v)) {
              throw new Error(`Expected rejection.${k} to equal ${JSON.stringify(v)}, got ${JSON.stringify((err as any)[k])}`);
            }
          }
        },
        toThrow: async (expected?: any) => base.rejects.toThrow(expected),
      };
    },
    toBe: (expected: unknown) => base.toBe(expected),
    toEqual: (expected: unknown) => base.toEqual(expected),
    toMatchObject: (subset: unknown) => base.toMatchObject(subset),
    toContain: (item: unknown) => base.toContain(item),
    toContainEqual: (item: unknown) => base.toContainEqual(item),
    toThrow: (expected?: any) => base.toThrow(expected),
    toBeNull: () => base.toBeNull(),
    toBeUndefined: () => base.toBeUndefined(),
    toBeDefined: () => base.toBeDefined(),
    toBeNaN: () => base.toBeNaN(),
    toHaveLength: (n: number) => base.toHaveLength(n),
    toMatch: (pattern: string | RegExp) => base.toMatch(pattern),
    toBeTruthy: () => base.toBeTruthy(),
    toBeFalsy: () => base.toBeFalsy(),
    toBeGreaterThan: (n: number) => base.toBeGreaterThan(n),
    toBeGreaterThanOrEqual: (n: number) => base.toBeGreaterThanOrEqual(n),
    toBeLessThan: (n: number) => base.toBeLessThan(n),
    toBeLessThanOrEqual: (n: number) => base.toBeLessThanOrEqual(n),
    toHaveBeenCalled: () => {
      const count = actual?.mock?.calls?.length ?? 0;
      assertFlag(count > 0, `Expected mock ${negated ? "not " : ""}to have been called (got ${count})`);
    },
    toHaveBeenCalledTimes: (n: number) => {
      const count = actual?.mock?.calls?.length ?? 0;
      assertFlag(count === n, `Expected mock to have been called ${n} times, got ${count}`);
    },
    toHaveBeenLastCalledWith: (...expectedArgs: any[]) => {
      const calls: any[][] = actual?.mock?.calls ?? [];
      const last = calls.length > 0 ? calls[calls.length - 1] : undefined;
      const matched = calls.length > 0 && deepEqual(last, expectedArgs);
      assertFlag(
        matched,
        `Expected last call ${negated ? "not " : ""}to match ${JSON.stringify(expectedArgs)}, got ${JSON.stringify(last)}`,
      );
    },
    toHaveBeenNthCalledWith: (n: number, ...expectedArgs: any[]) => {
      const calls: any[][] = actual?.mock?.calls ?? [];
      const nth = n >= 1 && n <= calls.length ? calls[n - 1] : undefined;
      const matched = n >= 1 && n <= calls.length && deepEqual(nth, expectedArgs);
      assertFlag(
        matched,
        `Expected call #${n} ${negated ? "not " : ""}to match ${JSON.stringify(expectedArgs)}, got ${JSON.stringify(nth)}`,
      );
    },
    toHaveBeenCalledWith: (...expectedArgs: any[]) => {
      const calls: any[][] = actual?.mock?.calls ?? [];
      const matched = calls.some((c) => deepEqual(c, expectedArgs));
      assertFlag(
        matched,
        `Expected mock ${negated ? "not " : ""}to have been called with ${JSON.stringify(expectedArgs)}, actual calls: ${JSON.stringify(calls)}`,
      );
    },
    toHaveProperty: (path: string | string[], expectedValue?: any) => {
      const res = getProp(actual, path);
      const hasExpected = expectedValue !== undefined;
      const ok = hasExpected ? res.found && deepEqual(res.value, expectedValue) : res.found;
      assertFlag(
        ok,
        `Expected object ${negated ? "not " : ""}to have property ${String(path)}${hasExpected ? ` = ${JSON.stringify(expectedValue)}` : ""}`,
      );
    },
  };
}

export const expect = Object.assign(
  function expect(actual: any) {
    return wrapExpect(actual, false);
  },
  {
    objectContaining(expected: Record<string, any>) {
      return { [OBJECT_CONTAINING]: true, expected };
    },
    any(ctor: any) {
      return { [EXPECT_ANY]: true, ctor };
    },
  },
);

export namespace jest {
  export type Mock<R = any, A extends any[] = any[]> = MockFn<(...args: A) => R>;
  export type Mocked<T> = { [K in keyof T]: T[K] extends (...args: any[]) => any ? MockFn<T[K]> : T[K] };
}
