import { decode, encode } from "@msgpack/msgpack";
import type { ClientFrame } from "@/generated/ClientFrame";
import type { RpcError } from "@/generated/RpcError";
import type { RpcMethod, RpcMethods } from "@/generated/rpc";
import type { ServerFrame } from "@/generated/ServerFrame";

export type SocketStatus = "connecting" | "open" | "closed";

/** An RPC failure, with the core's error code. */
export class CoreError extends Error {
  readonly code: RpcError["code"] | "disconnected" | "timeout";

  constructor(code: CoreError["code"], message: string) {
    super(message);
    this.name = "CoreError";
    this.code = code;
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type TopicListener = (data: unknown, error?: string) => void;
/**
 * Terminal output: `reset` means clear the terminal first (its state, on attach or after
 * falling behind). Call `drawn` once the output is on screen: the core keeps only so much
 * undrawn output in flight (flow control), so a terminal that never calls it stalls.
 */
export type PtyListener = (data: Uint8Array, reset: boolean, drawn: () => void) => void;

const encoder = new TextEncoder();

const MAX_RETRY_MS = 8_000;
const RPC_TIMEOUT_MS = 10 * 60_000;

/**
 * One WebSocket to the core: typed RPC calls and ref-counted topic subscriptions. The core
 * pushes a topic's full state on subscribe and after every change, so nothing polls. On
 * reconnect every live subscription is renewed and gets a fresh snapshot.
 */
export class CoreClient {
  private socket: WebSocket | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly topics = new Map<string, Set<TopicListener>>();
  private readonly ptys = new Map<string, Set<PtyListener>>();
  private readonly statusListeners = new Set<(status: SocketStatus) => void>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private disposed = false;
  status: SocketStatus = "connecting";

  constructor(private readonly url: string) {}

  connect(): void {
    if (this.disposed || this.socket) return;
    this.setStatus("connecting");
    const socket = new WebSocket(this.url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.setStatus("open");
      for (const topic of this.topics.keys()) this.send({ t: "sub", topic });
      for (const id of this.ptys.keys()) this.send({ t: "sub", topic: `pty/${id}` });
    };
    socket.onmessage = (event) => this.receive(event.data);
    socket.onclose = () => {
      this.socket = undefined;
      for (const [id, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new CoreError("disconnected", "Lost connection to the Mosim core"));
        this.pending.delete(id);
      }
      if (this.disposed) return;
      this.setStatus("closed");
      const delay = Math.min(400 * 2 ** this.attempt, MAX_RETRY_MS);
      this.attempt += 1;
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.retryTimer);
    this.socket?.close();
  }

  onStatus(listener: (status: SocketStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Calls an RPC method. Params and result are typed from the core's RPC table. */
  call<M extends RpcMethod>(
    method: M,
    params: RpcMethods[M]["params"],
    timeoutMs = RPC_TIMEOUT_MS,
  ): Promise<RpcMethods[M]["result"]> {
    return new Promise((resolve, reject) => {
      if (this.status !== "open") {
        reject(new CoreError("disconnected", "Not connected to the Mosim core"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CoreError("timeout", `${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.send({ t: "rpc", id, method, params });
    });
  }

  /** Subscribes to a topic. Listeners on the same topic share one subscription. */
  subscribe(topic: string, listener: TopicListener): () => void {
    let listeners = this.topics.get(topic);
    if (!listeners) {
      listeners = new Set();
      this.topics.set(topic, listeners);
      if (this.status === "open") this.send({ t: "sub", topic });
    }
    listeners.add(listener);
    return () => {
      const set = this.topics.get(topic);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) {
        this.topics.delete(topic);
        if (this.status === "open") this.send({ t: "unsub", topic });
      }
    };
  }

  /** Streams a terminal's output (its scrollback first, with `reset`). */
  attachPty(id: string, listener: PtyListener): () => void {
    let listeners = this.ptys.get(id);
    if (!listeners) {
      listeners = new Set();
      this.ptys.set(id, listeners);
      if (this.status === "open") this.send({ t: "sub", topic: `pty/${id}` });
    }
    listeners.add(listener);
    return () => {
      const set = this.ptys.get(id);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) {
        this.ptys.delete(id);
        if (this.status === "open") this.send({ t: "unsub", topic: `pty/${id}` });
      }
    };
  }

  /** Sends keystrokes to a terminal. */
  writePty(id: string, data: string | Uint8Array): void {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    this.send({ t: "pty", id, data: bytes });
  }

  private setStatus(status: SocketStatus) {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private send(
    frame:
      | Exclude<ClientFrame, { t: "rpc" }>
      | { t: "rpc"; id: number; method: string; params: unknown },
  ) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(encode(frame));
  }

  private receive(raw: unknown) {
    let frame: ServerFrame;
    try {
      frame =
        typeof raw === "string"
          ? (JSON.parse(raw) as ServerFrame)
          : (decode(new Uint8Array(raw as ArrayBuffer)) as ServerFrame);
    } catch {
      return;
    }
    switch (frame.t) {
      case "res": {
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        this.pending.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.err) pending.reject(new CoreError(frame.err.code, frame.err.message));
        else pending.resolve(frame.ok ?? null);
        return;
      }
      case "evt":
        for (const listener of this.topics.get(frame.topic) ?? []) listener(frame.data);
        return;
      case "err":
        for (const listener of this.topics.get(frame.topic) ?? [])
          listener(undefined, frame.message);
        return;
      case "pty": {
        const data =
          frame.data instanceof Uint8Array
            ? frame.data
            : new Uint8Array(frame.data as unknown as number[]);
        const listeners = [...(this.ptys.get(frame.id) ?? [])];
        // Acked once every listener has drawn it.
        let left = listeners.length;
        const { id, end } = frame;
        const drawn = () => {
          left -= 1;
          if (left === 0) this.send({ t: "ack", id, end: Number(end) });
        };
        for (const listener of listeners) listener(data, frame.reset, drawn);
        return;
      }
    }
  }
}
