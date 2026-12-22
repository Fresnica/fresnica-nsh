// No sensitive sheet children may mount before the native window confirms protection.
// A closed or replaced sheet must ignore a late native callback.
export function createSecureSheetGate<T>(callbacks: {
  confirm: (anchor: T) => Promise<boolean>;
  ready: () => void;
  unavailable: () => void;
  retry: (task: () => void) => () => void;
}) {
  let generation = 0;
  let closed = false;
  let cancelRetry: (() => void) | undefined;
  const invalidate = () => {
    generation += 1;
    cancelRetry?.();
    cancelRetry = undefined;
  };
  return {
    open(anchor: T) {
      if (closed) return;
      invalidate();
      const id = generation;
      const confirm = async (remaining: number) => {
        if (closed || id !== generation) return;
        let ok = false;
        try { ok = await callbacks.confirm(anchor); } catch { /* deny by default */ }
        if (closed || id !== generation) return;
        if (ok) callbacks.ready();
        else if (remaining === 0) callbacks.unavailable();
        else cancelRetry = callbacks.retry(() => void confirm(remaining - 1));
      };
      void confirm(5);
    },
    close() { closed = true; invalidate(); },
  };
}
