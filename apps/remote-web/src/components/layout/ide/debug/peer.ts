//! Correlates DAP replies within one adapter session and rejects outstanding requests on close.
import type { DebugProtocol as D } from "@vscode/debugprotocol";

type Reply = {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Message = D.Event | D.Request | D.Response;

export class Peer {
  private sequence = 0;
  private pending = new Map<number, Reply>();
  private closed = false;
  constructor(
    readonly id: number,
    private send: (message: Message) => Promise<void>,
    private event: (event: D.Event) => void,
    private child: (request: D.StartDebuggingRequestArguments) => Promise<void>,
  ) {}

  request<T = unknown>(command: string, args: unknown = {}, timeout = 20000): Promise<T> {
    if (this.closed) return Promise.reject(new Error("DAP session closed"));
    const seq = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error("Debug adapter timeout (" + command + ")"));
      }, timeout);
      this.pending.set(seq, { resolve: (value) => resolve(value as T), reject, timer });
      this.send({ seq, type: "request", command, arguments: args }).catch((e) => {
        clearTimeout(timer);
        this.pending.delete(seq);
        reject(e);
      });
    });
  }
  async accept(message: Message) {
    if (this.closed) return;
    if ("event" in message) {
      this.event(message);
    } else if ("request_seq" in message) {
      const request = this.pending.get(message.request_seq);
      if (!request) return;
      this.pending.delete(message.request_seq);
      clearTimeout(request.timer);
      if (message.success) request.resolve(message.body);
      else request.reject(new Error(message.body?.error?.format || message.message || message.command));
    } else {
      let error: string | undefined;
      if (message.command === "startDebugging") {
        try {
          await this.child(message.arguments);
        } catch (reason) {
          error = String(reason);
        }
      } else error = "Unsupported reverse request " + message.command;
      if (!this.closed)
        await this.send({
          type: "response",
          seq: ++this.sequence,
          request_seq: message.seq,
          command: message.command,
          success: !error,
          message: error,
        });
    }
  }
  close() {
    this.closed = true;
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("DAP session closed"));
    }
    this.pending.clear();
  }
}
