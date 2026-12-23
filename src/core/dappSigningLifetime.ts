/** Owns local async work for a single browser signing scope, not WebView caller identity. */
export function createDappSigningLifetime() {
  let revision = 0;
  let active: AbortController | null = null;

  function capture(stillCurrent: () => boolean): () => boolean {
    const captured = revision;
    return () => revision === captured && stillCurrent();
  }

  return {
    capture,
    attempt(stillCurrent: () => boolean) {
      if (active || !stillCurrent()) return null;
      const controller = new AbortController();
      const isBound = capture(stillCurrent);
      active = controller;
      return {
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted && isBound(),
        finish() { if (active === controller) active = null; },
      };
    },
    retire() {
      revision++;
      const retired = active;
      active = null;
      retired?.abort();
    },
  };
}
