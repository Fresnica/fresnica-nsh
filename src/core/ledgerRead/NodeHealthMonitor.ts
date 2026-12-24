import type { NodeReadFailure } from './NodeReadError';

// Root verification may establish a cold TLS connection. Keep this separate from business-read budgets.
export const HORIZON_NODE_PROBE_TIMEOUT_MS = 25_000;

// Public diagnostic state only; health does not authorize a transaction or a network change.
export type NodeHealthSnapshot = Readonly<{
  endpoint: string;
  generation: number;
  phase: 'checking' | 'healthy' | 'cooldown' | 'wrong-network' | 'paused' | 'closed';
  failure?: NodeReadFailure;
}>;

export type NodeHealthMonitor = Readonly<{
  getSnapshot: () => NodeHealthSnapshot;
  subscribe: (listener: () => void) => () => void;
  retry: () => void;
}>;
