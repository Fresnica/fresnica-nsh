export interface WcRelayTransport {
  send(payloadJson: string): void;
  close(): void;
}

export type WcRelayFactory = (
  url: string,
  onMessage: (data: string) => void,
  onClose: () => void,
  onOpen: () => void,
) => WcRelayTransport;

export const defaultWcRelayConnect: WcRelayFactory = (url, onMessage, onClose, onOpen) => {
  const ws = new WebSocket(url);
  ws.onopen = () => onOpen();
  ws.onmessage = (ev) => { if (typeof ev.data === "string") onMessage(ev.data); };
  ws.onclose = onClose;
  ws.onerror = onClose;
  return {
    send(payloadJson) {
      if (ws.readyState !== WebSocket.OPEN) throw new Error("WalletConnect relay is not open.");
      ws.send(payloadJson);
    },
    close() { ws.close(); },
  };
};

export interface WcRelayMessage {
  id?: string | number;
  jsonrpc?: string;
  method?: string;
  params?: { id?: string; data?: { topic?: string; message?: string } };
  result?: unknown;
  error?: unknown;
}

/** Wait for a socket open and a matching IRN acknowledgement before reporting an operation. */
export class WcRelay {
  private transport?: WcRelayTransport;
  private opened = false;
  private closed = false;
  private seq = 1;
  private readonly ready: Promise<void>;
  private markReady!: () => void;
  private rejectReady!: (error: Error) => void;
  private readonly deadline: ReturnType<typeof setTimeout>;
  private readonly pending = new Map<string, (response?: WcRelayMessage) => void>();
  private readonly subscriptions = new Map<string, Promise<string>>();
  private readonly acknowledgedTopics = new Set<string>();

  constructor(
    url: string,
    connect: WcRelayFactory,
    onMessage: (topic: string, message: string) => void,
    onStatus: (connected: boolean) => void,
    private readonly waitMs = 10_000,
  ) {
    this.ready = new Promise((resolve, reject) => {
      this.markReady = resolve;
      this.rejectReady = reject;
    });
    // A caller can construct and close without issuing a request.
    void this.ready.catch(() => {});
    this.deadline = setTimeout(() => this.close(), this.waitMs);
    this.onStatus = onStatus;
    try {
      this.transport = connect(url, (raw) => {
        if (!this.opened || this.closed || raw.length > 250_000) return;
        let message: WcRelayMessage;
        try { message = JSON.parse(raw) as WcRelayMessage; } catch { return; }
        if (!message || message.jsonrpc !== "2.0") return;
        if (message.method === "irn_subscription") {
          void this.receiveSubscription(message, onMessage).catch(() => {});
        } else if (message.method === undefined && typeof message.id === "string") {
          this.pending.get(message.id)?.(message);
        }
      }, () => this.close(), () => {
        if (this.closed || this.opened) return;
        clearTimeout(this.deadline);
        this.opened = true;
        this.markReady();
        this.onStatus(true);
      });
      if (this.closed) this.transport.close();
    } catch {
      this.close();
    }
  }

  private readonly onStatus: (connected: boolean) => void;

  private async receiveSubscription(
    message: WcRelayMessage,
    dispatch: (topic: string, message: string) => void,
  ): Promise<void> {
    const topic = message.params?.data?.topic;
    const body = message.params?.data?.message;
    if (typeof topic !== "string" || !/^[0-9a-f]{64}$/.test(topic) || typeof body !== "string" || !body) return;
    if (typeof message.id !== "string" && typeof message.id !== "number") return;
    const pending = this.subscriptions.get(topic);
    if (!pending || await pending !== message.params?.id || this.subscriptions.get(topic) !== pending || this.closed) return;
    this.transport?.send(JSON.stringify({ id: message.id, jsonrpc: "2.0", result: true }));
    dispatch(topic, body);
  }

  get isOpen(): boolean { return this.opened && !this.closed; }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.isOpen ? this.sendRequest(method, params) : this.ready.then(() => this.sendRequest(method, params));
  }

  private sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.isOpen || !this.transport) return Promise.reject(new Error("WalletConnect relay is disconnected."));
    const transport = this.transport;
    const id = String(this.seq++);
    return new Promise((resolve, reject) => {
      const finish = (response?: WcRelayMessage) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        if (!response || response.error != null || !("result" in response)) {
          reject(new Error("WalletConnect relay did not acknowledge the request."));
        } else {
          resolve(response.result);
        }
      };
      const timer = setTimeout(finish, this.waitMs);
      this.pending.set(id, finish);
      try {
        transport.send(JSON.stringify({ id, jsonrpc: "2.0", method, params }));
      } catch {
        finish();
        this.close();
      }
    });
  }

  hasAcknowledgedSubscription(topic: string): boolean {
    return this.isOpen && this.acknowledgedTopics.has(topic);
  }

  subscribe(topic: string): Promise<string> {
    const existing = this.subscriptions.get(topic);
    if (existing) return existing;
    const pending = this.request("irn_subscribe", { topic }).then((result) => {
      if (typeof result !== "string" || !result) throw new Error("WalletConnect relay rejected the subscription.");
      if (this.isOpen && this.subscriptions.get(topic) === pending) this.acknowledgedTopics.add(topic);
      return result;
    });
    this.subscriptions.set(topic, pending);
    void pending.catch(() => {
      if (this.subscriptions.get(topic) === pending) this.subscriptions.delete(topic);
    });
    return pending;
  }

  async unsubscribe(topic: string): Promise<void> {
    const pending = this.subscriptions.get(topic);
    if (!pending) return;
    this.subscriptions.delete(topic);
    this.acknowledgedTopics.delete(topic);
    const id = await pending;
    await this.request("irn_unsubscribe", { topic, id });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.rejectReady(new Error("WalletConnect relay is disconnected."));
    for (const finish of this.pending.values()) finish();
    this.subscriptions.clear();
    this.acknowledgedTopics.clear();
    try { this.transport?.close(); } catch { /* Socket is already closed. */ }
    this.onStatus(false);
  }
}
