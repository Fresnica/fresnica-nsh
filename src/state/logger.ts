import { signal } from "nsh";

export type LogLevel = "info" | "warn" | "error";

export interface SessionLogEntry {
  id: number;
  ts: string;
  level: LogLevel;
  category: string;
  message: string;
}

const MAX_LOGS = 100;
let logSeq = 1;

export const sessionId = `session-${Date.now().toString(36).slice(-6)}-1`;
export const sessionLogs = signal<SessionLogEntry[]>([]);

/** Redacts Stellar secret keys (`S...`) and 12+ lowercase word sequences resembling BIP-39 phrases. */
export function sanitizeLogMessage(raw: string): string {
  return raw
    .replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_SECRET]")
    .replace(/\b(?:[a-z]{3,10}\s+){11,23}[a-z]{3,10}\b/g, "[REDACTED_PHRASE]");
}

export function logEvent(category: string, message: string, level: LogLevel = "info"): void {
  const entry: SessionLogEntry = {
    id: logSeq++,
    ts: new Date().toISOString().slice(11, 19),
    level,
    category,
    message: sanitizeLogMessage(message),
  };
  sessionLogs.set([entry, ...sessionLogs()].slice(0, MAX_LOGS));
}

export function clearSessionLogs(): void {
  sessionLogs.set([]);
}

export function exportSessionLogsText(): string {
  return sessionLogs()
    .map((e) => `[${e.ts}] [${e.level.toUpperCase()}] [${e.category}] ${e.message}`)
    .join("\n");
}
