// Stand-in for the `ws` package inside the Worker bundle (wrangler.toml
// [alias], docs/Frontliner-Cloudflare.md §7.2). The reused src/server game
// code (GameServer, Roster, SocketIngress, JoinFlow) only needs this much of
// a ws WebSocket: send, close, readyState, the OPEN/CLOSED constants (static
// and on the instance), and on/off/removeAllListeners for "message"
// (delivered as a Buffer, like ws), "close" and "error".
//
// It wraps the server end of a Cloudflare `WebSocketPair` that the GameRoom
// has already `accept()`ed. Nothing here is a server: there is no
// WebSocketServer on the edge (the Worker routes upgrades to Durable Objects).

import { Buffer } from "node:buffer";

type Listener = (...args: any[]) => void;

/** How long a close we started waits for the peer's close frame. */
const CLOSE_FALLBACK_MS = 5_000;

/**
 * The code sent on close. Workers pass ws's codes through (1002, 1011, 1013
 * and the 4xxx game codes included); only the codes that must never appear
 * on the wire (1005 no status, 1006 abnormal, 1015 TLS) become 1000.
 */
function sendableCode(code: number | undefined): number {
  if (code === undefined || code === 1005 || code === 1006 || code === 1015) {
    return 1000;
  }
  return code;
}

/** Workers refuse a close reason over 123 UTF-8 bytes. */
function sendableReason(reason: string | Buffer | undefined): string {
  if (reason === undefined) return "";
  let s = typeof reason === "string" ? reason : reason.toString("utf8");
  while (new TextEncoder().encode(s).length > 123) s = s.slice(0, -1);
  return s;
}

export class WebSocketShim {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  private state: number = WebSocketShim.OPEN;
  private readonly listeners = new Map<string, Listener[]>();
  private closeEmitted = false;
  private fallback: ReturnType<typeof setTimeout> | undefined;
  /** Frames received (for the room's billing counter). */
  messagesIn = 0;

  constructor(private readonly socket: WebSocket) {
    // Newer compatibility dates deliver binary frames as Blob by default
    // (the WHATWG behaviour); ws delivers bytes, so ask for ArrayBuffers.
    try {
      (socket as unknown as { binaryType: string }).binaryType = "arraybuffer";
    } catch {
      // An older runtime without binaryType already uses ArrayBuffer.
    }
    socket.addEventListener("message", (event: MessageEvent) => {
      this.messagesIn++;
      const data = event.data;
      const buf =
        typeof data === "string"
          ? Buffer.from(data, "utf8")
          : Buffer.from(data as ArrayBuffer);
      this.emit("message", buf, typeof data !== "string");
    });
    socket.addEventListener("close", (event: CloseEvent) => {
      // Complete the closing handshake if the peer started it.
      if (this.state === WebSocketShim.OPEN) {
        try {
          socket.close(sendableCode(event.code), sendableReason(event.reason));
        } catch {
          // Already closed.
        }
      }
      this.finishClose(event.code, event.reason);
    });
    socket.addEventListener("error", (event: Event) => {
      const err =
        (event as ErrorEvent).error instanceof Error
          ? (event as ErrorEvent).error
          : new Error(String((event as ErrorEvent).message ?? "error"));
      this.emit("error", err);
      this.finishClose(1006, "");
    });
  }

  get readyState(): number {
    return this.state;
  }

  /** The wrapped Cloudflare socket (tests). */
  get raw(): WebSocket {
    return this.socket;
  }

  send(
    data: Uint8Array | ArrayBuffer | string,
    cb?: (err?: Error) => void,
  ): void {
    if (this.state !== WebSocketShim.OPEN) {
      // Like ws: sending on a socket that is closing is not a throw.
      cb?.(new Error("WebSocket is not open"));
      return;
    }
    try {
      this.socket.send(data);
      cb?.();
    } catch (error) {
      cb?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  close(code?: number, reason?: string | Buffer): void {
    if (this.state >= WebSocketShim.CLOSING) return;
    this.state = WebSocketShim.CLOSING;
    try {
      this.socket.close(sendableCode(code), sendableReason(reason));
    } catch {
      // The peer is already gone.
    }
    // ws emits "close" once the handshake ends or times out; a peer that
    // never answers must not leave the game waiting on it.
    this.fallback = setTimeout(
      () => this.finishClose(code ?? 1006, ""),
      CLOSE_FALLBACK_MS,
    );
  }

  terminate(): void {
    this.close(1000);
    this.finishClose(1006, "");
  }

  on(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  addListener(event: string, listener: Listener): this {
    return this.on(event, listener);
  }

  once(event: string, listener: Listener): this {
    const wrapped: Listener = (...args) => {
      this.off(event, wrapped);
      listener(...args);
    };
    return this.on(event, wrapped);
  }

  off(event: string, listener: Listener): this {
    const list = this.listeners.get(event);
    if (list !== undefined) {
      this.listeners.set(
        event,
        list.filter((l) => l !== listener),
      );
    }
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    return this.off(event, listener);
  }

  removeAllListeners(event?: string): this {
    if (event === undefined) this.listeners.clear();
    else this.listeners.delete(event);
    return this;
  }

  hasListener(event: string, listener: Listener): boolean {
    return this.listeners.get(event)?.includes(listener) ?? false;
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }

  emit(event: string, ...args: unknown[]): boolean {
    const list = this.listeners.get(event);
    if (list === undefined || list.length === 0) return false;
    for (const l of [...list]) {
      try {
        const r = l(...args) as unknown;
        if (r instanceof Promise) {
          r.catch((error) => console.error(`ws ${event} listener`, error));
        }
      } catch (error) {
        console.error(`ws ${event} listener`, error);
      }
    }
    return true;
  }

  private finishClose(code: number, reason: string): void {
    this.state = WebSocketShim.CLOSED;
    if (this.fallback !== undefined) {
      clearTimeout(this.fallback);
      this.fallback = undefined;
    }
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.emit("close", code, Buffer.from(reason ?? "", "utf8"));
  }
}

/** Not available on the edge; present so a stray import fails loudly. */
export class WebSocketServer {
  constructor() {
    throw new Error("ws.WebSocketServer is not available in the Worker");
  }
}

export { WebSocketShim as WebSocket };
export default WebSocketShim;
