// Driver for the WP1 tick spike (edge/src/spike/TickSpike.ts).
//
//   npx tsx scripts/frontliner/tickSpike.ts prepare
//       writes edge/.spike-assets/ (index.html + a 24 MiB big.bin)
//   npx tsx scripts/frontliner/tickSpike.ts run --url <base> [--clients 20]
//       [--minutes 45] [--send-hz 1.5] [--room <name>]
//       opens N sockets, sends ~send-hz small messages per socket per second
//       (players' pings, hashes and intents), counts the ~200 B frames the DO
//       broadcasts every 100 ms, and prints a JSON verdict at the end.
//
// PASS needs: the 24 MiB asset served whole, nodejs_compat createHash correct,
// no socket closed by the server, no DO restart, >= 95% of the nominal 10 Hz
// tick rate, >= 99% of the DO's frames reaching every client, p99
// inter-frame gap <= 250 ms. CPU time and the request / duration counters
// are only visible in the Cloudflare dashboard (Workers & Pages >
// frontliner-spike > Metrics, and the Durable Objects tab): record them next
// to this script's output.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ASSET_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../edge/.spike-assets",
);
const BIG_BYTES = 24 * 1024 * 1024;

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function prepare() {
  mkdirSync(ASSET_DIR, { recursive: true });
  writeFileSync(
    join(ASSET_DIR, "index.html"),
    "<!doctype html><title>spike</title>ok\n",
  );
  const buf = Buffer.alloc(BIG_BYTES);
  for (let i = 0; i < buf.length; i += 4)
    buf.writeUInt32LE((i * 2654435761) >>> 0, i);
  writeFileSync(join(ASSET_DIR, "big.bin"), buf);
  const sha = createHash("sha256").update(buf).digest("hex");
  writeFileSync(join(ASSET_DIR, "big.sha256"), sha + "\n");
  console.log(`wrote ${ASSET_DIR} (big.bin ${BIG_BYTES} bytes, sha256 ${sha})`);
}

interface ClientState {
  frames: number;
  lastAt: number;
  gaps: number[];
  closedBy: { code: number; reason: string } | null;
  errors: number;
}

function pct(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)];
}

async function run() {
  const base = arg("url", "http://localhost:8788").replace(/\/+$/, "");
  const clients = Number(arg("clients", "20"));
  const minutes = Number(arg("minutes", "45"));
  const sendHz = Number(arg("send-hz", "1.5"));
  const room = arg("room", `spike-${Date.now()}`);
  const wsBase = base.replace(/^http/, "ws");
  const verdict: Record<string, unknown> = {
    base,
    clients,
    minutes,
    sendHz,
    room,
  };

  // 1. nodejs_compat createHash
  const hash = (await (await fetch(`${base}/spike/hash`)).json()) as {
    sha256: string;
  };
  const expected = createHash("sha256").update("frontliner").digest("hex");
  verdict.createHash =
    hash.sha256 === expected ? "ok" : `MISMATCH ${hash.sha256}`;

  // 2. 24 MiB asset
  const big = await fetch(`${base}/big.bin`);
  const bytes = new Uint8Array(await big.arrayBuffer());
  const bigSha = createHash("sha256").update(bytes).digest("hex");
  verdict.bigAsset = {
    status: big.status,
    bytes: bytes.length,
    ok: big.status === 200 && bytes.length === BIG_BYTES,
    sha256: bigSha,
  };

  // 3. the tick loop
  const states: ClientState[] = [];
  const sockets: WebSocket[] = [];
  await Promise.all(
    Array.from({ length: clients }, (_, i) => {
      const st: ClientState = {
        frames: 0,
        lastAt: 0,
        gaps: [],
        closedBy: null,
        errors: 0,
      };
      states.push(st);
      return new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `${wsBase}/spike/ws?room=${encodeURIComponent(room)}`,
        );
        sockets.push(ws);
        ws.onopen = () => resolve();
        ws.onerror = () => {
          st.errors++;
          reject(new Error(`socket ${i} failed to open`));
        };
        ws.onmessage = () => {
          const now = performance.now();
          if (st.lastAt > 0) st.gaps.push(now - st.lastAt);
          st.lastAt = now;
          st.frames++;
        };
        ws.onclose = (e) => {
          st.closedBy = { code: e.code, reason: e.reason };
        };
      });
    }),
  );
  const startedAt = Date.now();
  const firstStats = await (
    await fetch(`${base}/spike/stats?room=${room}`)
  ).json();
  const instanceStartedAt = (firstStats as { instanceStartedAt: number })
    .instanceStartedAt;

  const sendEvery = sendHz > 0 ? 1000 / sendHz : 0;
  const senders = sendEvery
    ? sockets.map((ws, i) =>
        setInterval(() => {
          if (ws.readyState === WebSocket.OPEN)
            ws.send(`{"t":"ping","c":${i}}`);
        }, sendEvery),
      )
    : [];

  const endAt = startedAt + minutes * 60_000;
  let restarts = 0;
  while (Date.now() < endAt) {
    await new Promise((r) =>
      setTimeout(r, Math.min(60_000, endAt - Date.now())),
    );
    const s = (await (
      await fetch(`${base}/spike/stats?room=${room}`)
    ).json()) as {
      instanceStartedAt: number;
      ticks: number;
      expectedTicks: number;
      gapP99Ms: number;
      sockets: number;
    };
    if (s.instanceStartedAt !== instanceStartedAt) restarts++;
    const open = states.filter((x) => x.closedBy === null).length;
    console.log(
      `${((Date.now() - startedAt) / 60_000).toFixed(1)} min: ticks ${s.ticks}/${s.expectedTicks}, ` +
        `DO gap p99 ${s.gapP99Ms} ms, sockets ${s.sockets} (client side open ${open})`,
    );
  }
  for (const t of senders) clearInterval(t);
  const doStats = await (await fetch(`${base}/spike/stop?room=${room}`)).json();
  await new Promise((r) => setTimeout(r, 500));
  for (const ws of sockets) ws.close();

  const elapsedMs = Date.now() - startedAt;
  const expectedFrames = Math.floor(elapsedMs / 100);
  const gaps = states.flatMap((s) => s.gaps).sort((a, b) => a - b);
  const minFrames = Math.min(...states.map((s) => s.frames));
  const serverClosed = states.filter(
    (s) => s.closedBy !== null && s.closedBy.reason !== "spike stopped",
  );
  const doTicks = (doStats as { ticks: number }).ticks;
  verdict.ticks = {
    elapsedMs,
    doTicks,
    nominalTicks: expectedFrames,
    // setInterval drifts a little per tick (as it does under Node); this is
    // the achieved rate against a perfect 10 Hz.
    tickRateRatio: Number((doTicks / expectedFrames).toFixed(4)),
    minFramesPerClient: minFrames,
    // Frames lost between the DO and a client.
    deliveredRatio: Number((minFrames / Math.max(1, doTicks)).toFixed(4)),
    clientGapP50Ms: Number(pct(gaps, 0.5).toFixed(1)),
    clientGapP99Ms: Number(pct(gaps, 0.99).toFixed(1)),
    clientGapMaxMs: Number((gaps[gaps.length - 1] ?? 0).toFixed(1)),
    serverClosedSockets: serverClosed.map((s) => s.closedBy),
    doRestarts: restarts,
    messagesSentPerClient: sendEvery ? Math.floor(elapsedMs / sendEvery) : 0,
  };
  verdict.durableObject = doStats;
  const t = verdict.ticks as Record<string, number | unknown[]>;
  const pass =
    verdict.createHash === "ok" &&
    (verdict.bigAsset as { ok: boolean }).ok &&
    serverClosed.length === 0 &&
    restarts === 0 &&
    (t.deliveredRatio as number) >= 0.99 &&
    (t.tickRateRatio as number) >= 0.95 &&
    (t.clientGapP99Ms as number) <= 250;
  verdict.result = pass ? "PASS" : "FAIL";
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(pass ? 0 : 1);
}

const cmd = process.argv[2];
if (cmd === "prepare") prepare();
else if (cmd === "run") await run();
else {
  console.log(
    "usage: tickSpike.ts prepare | run --url <base> [--clients 20] [--minutes 45]",
  );
  process.exit(2);
}
