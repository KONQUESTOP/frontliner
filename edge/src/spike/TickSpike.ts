// WP1 go/no-go spike (docs/Frontliner-Cloudflare.md §1, §11 WP1): can a
// Durable Object on the FREE plan run an in-memory setInterval(100) that
// broadcasts ~200 B to 20 sockets for 45 minutes without being evicted or
// hitting CPU limits? Also checks nodejs_compat createHash and that a 24 MiB
// static asset is served.
//
// A separate Worker ("frontliner-spike", edge/wrangler.spike.toml) so the
// production Worker's DO migrations never carry the spike class.
//
//   npx tsx scripts/frontliner/tickSpike.ts prepare           # writes the 24 MiB asset
//   npx wrangler dev -c edge/wrangler.spike.toml --port 8788  # local run
//   npx tsx scripts/frontliner/tickSpike.ts run --url http://localhost:8788 --minutes 2
//
// Deployed (owner, once the account exists):
//   npx wrangler deploy -c edge/wrangler.spike.toml
//   npx tsx scripts/frontliner/tickSpike.ts run --url https://frontliner-spike.<acct>.workers.dev --minutes 45
// then read CPU time, requests and DO duration in the dashboard.

import { DurableObject } from "cloudflare:workers";
import { createHash } from "node:crypto";

export interface SpikeEnv {
  ASSETS: Fetcher;
  TICK_SPIKE: DurableObjectNamespace<TickSpike>;
}

const TICK_MS = 100;
const FRAME_BYTES = 200;

export interface SpikeStats {
  room: string;
  running: boolean;
  /** When this DO instance was constructed: a change means it was evicted/restarted. */
  instanceStartedAt: number;
  intervalStartedAt: number | null;
  ticks: number;
  /** Ticks the elapsed time should have produced. */
  expectedTicks: number;
  sockets: number;
  socketsEver: number;
  framesOut: number;
  bytesOut: number;
  messagesIn: number;
  /** Gap between consecutive ticks (Date.now advances at each timer event). */
  gapP50Ms: number;
  gapP99Ms: number;
  gapMaxMs: number;
  /** Ticks whose gap was > 250 ms. */
  lateTicks: number;
  /** Wall time spent inside the tick callback (coarse in Workers). */
  tickWorkP99Ms: number;
  errors: string[];
}

export class TickSpike extends DurableObject<SpikeEnv> {
  private readonly startedAt = Date.now();
  private room = "";
  private interval: ReturnType<typeof setInterval> | null = null;
  private intervalStartedAt: number | null = null;
  private readonly sockets = new Set<WebSocket>();
  private socketsEver = 0;
  private ticks = 0;
  private framesOut = 0;
  private bytesOut = 0;
  private messagesIn = 0;
  private lastTickAt = 0;
  private lateTicks = 0;
  private gapMaxMs = 0;
  // Bounded histograms (1 ms buckets up to 2 s) instead of keeping every gap.
  private readonly gapHist = new Uint32Array(2001);
  private readonly workHist = new Uint32Array(101);
  private readonly errors: string[] = [];
  private readonly pad = "x".repeat(FRAME_BYTES);

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    this.room = url.searchParams.get("room") ?? "default";
    if (url.pathname === "/spike/ws") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("expected websocket", { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      // Not hibernation: the in-memory interval must keep running, as the
      // real GameRoom's will.
      server.accept();
      this.sockets.add(server);
      this.socketsEver++;
      server.addEventListener("message", () => {
        this.messagesIn++;
      });
      const drop = () => {
        this.sockets.delete(server);
      };
      server.addEventListener("close", drop);
      server.addEventListener("error", drop);
      this.start();
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/spike/stats") return Response.json(this.stats());
    if (url.pathname === "/spike/stop") {
      this.stop();
      return Response.json(this.stats());
    }
    return new Response("not found", { status: 404 });
  }

  private start() {
    if (this.interval !== null) return;
    this.intervalStartedAt = Date.now();
    this.lastTickAt = this.intervalStartedAt;
    this.interval = setInterval(() => this.tick(), TICK_MS);
  }

  private stop() {
    if (this.interval !== null) clearInterval(this.interval);
    this.interval = null;
    for (const ws of this.sockets) {
      try {
        ws.close(1000, "spike stopped");
      } catch {
        // already closed
      }
    }
    this.sockets.clear();
  }

  private tick() {
    const t0 = Date.now();
    const gap = t0 - this.lastTickAt;
    this.lastTickAt = t0;
    this.ticks++;
    if (this.ticks > 1) {
      this.gapHist[Math.min(2000, Math.max(0, gap))]++;
      if (gap > this.gapMaxMs) this.gapMaxMs = gap;
      if (gap > 250) this.lateTicks++;
    }
    // One encoding, sent to every socket (as GameServer.endTurn does).
    const head = `{"t":"turn","n":${this.ticks},"at":${t0},"p":"`;
    const frame =
      head +
      this.pad.slice(0, Math.max(0, FRAME_BYTES - head.length - 2)) +
      '"}';
    for (const ws of this.sockets) {
      try {
        ws.send(frame);
        this.framesOut++;
        this.bytesOut += frame.length;
      } catch (e) {
        this.sockets.delete(ws);
        this.note(`send: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (this.sockets.size === 0 && this.socketsEver > 0) {
      // Everyone left: stop so the DO can be evicted.
      this.stop();
    }
    this.workHist[Math.min(100, Date.now() - t0)]++;
  }

  private note(msg: string) {
    if (this.errors.length < 20)
      this.errors.push(`${new Date().toISOString()} ${msg}`);
  }

  private stats(): SpikeStats {
    const now = Date.now();
    return {
      room: this.room,
      running: this.interval !== null,
      instanceStartedAt: this.startedAt,
      intervalStartedAt: this.intervalStartedAt,
      ticks: this.ticks,
      expectedTicks:
        this.intervalStartedAt === null
          ? 0
          : Math.floor((now - this.intervalStartedAt) / TICK_MS),
      sockets: this.sockets.size,
      socketsEver: this.socketsEver,
      framesOut: this.framesOut,
      bytesOut: this.bytesOut,
      messagesIn: this.messagesIn,
      gapP50Ms: percentile(this.gapHist, 0.5),
      gapP99Ms: percentile(this.gapHist, 0.99),
      gapMaxMs: this.gapMaxMs,
      lateTicks: this.lateTicks,
      tickWorkP99Ms: percentile(this.workHist, 0.99),
      errors: this.errors,
    };
  }
}

function percentile(hist: Uint32Array, q: number): number {
  let total = 0;
  for (const n of hist) total += n;
  if (total === 0) return 0;
  const target = Math.ceil(total * q);
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i];
    if (seen >= target) return i;
  }
  return hist.length - 1;
}

export default {
  async fetch(req: Request, env: SpikeEnv): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/spike/hash") {
      // nodejs_compat: node:crypto createHash must work in the Worker.
      const hex = createHash("sha256").update("frontliner").digest("hex");
      // The driver compares it with Node's own sha256("frontliner").
      return Response.json({ sha256: hex });
    }
    if (url.pathname.startsWith("/spike/")) {
      const room = url.searchParams.get("room") ?? "default";
      const stub = env.TICK_SPIKE.get(env.TICK_SPIKE.idFromName(room));
      return stub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<SpikeEnv>;
