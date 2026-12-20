// Thin Jest compatibility shim over nsh/test for verbatim ref-mobile pure-TS unit tests.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect as nshExpect,
  test as nshTest,
} from "nsh/test";

export { afterAll, afterEach, beforeAll, beforeEach, describe };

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
  const results: Array<{ type: "return" | "throw"; value: any }> = [];

  const mockFn = function (...args: any[]) {
    calls.push(args);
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

  mockFn.mock = { calls, results };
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
    results.length = 0;
    return mockFn;
  };
  mockFn.mockReset = () => {
    calls.length = 0;
    results.length = 0;
    onceQueue = [];
    impl = undefined;
    return mockFn;
  };
  mockFn.mockRestore = () => {};
  return mockFn;
}

export const jest = {
  fn: createMockFn,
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

function deepEqual(a: any, b: any): boolean {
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
      return base.resolves;
    },
    get rejects() {
      return base.rejects;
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

export function expect(actual: any) {
  return wrapExpect(actual, false);
}
