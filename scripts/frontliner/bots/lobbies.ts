// What a homepage tab learns before joining: the deployment's commit and
// worker count (from the served page's BOOTSTRAP_CONFIG), and the public lobby
// list (the /wN/lobbies socket's first "full" frame).

import type { PublicGameInfo } from "@openfront/shared/WireSchemas";
import { decodeLobbyMessage } from "@openfront/shared/ZbinWire";
import WebSocket from "ws";
import { wsOrigin } from "./common";

export interface TargetInfo {
  httpOrigin: string;
  wsOrigin: string;
  gitCommit: string;
  numWorkers: number;
}

export async function resolveTarget(httpOrigin: string): Promise<TargetInfo> {
  const origin = httpOrigin.replace(/\/+$/, "");
  const res = await fetch(`${origin}/`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GET ${origin}/ -> ${res.status}`);
  const html = await res.text();
  const commit = /gitCommit:\s*"([^"]{1,64})"/.exec(html)?.[1];
  if (commit === undefined) throw new Error("no gitCommit in served page");
  // cluster: {"a":{"host":"…","numWorkers":2}}  (or a legacy numWorkers: N)
  const nw =
    /"numWorkers"\s*:\s*(\d+)/.exec(html)?.[1] ??
    /numWorkers:\s*(\d+)/.exec(html)?.[1] ??
    "1";
  return {
    httpOrigin: origin,
    wsOrigin: wsOrigin(origin),
    gitCommit: commit,
    numWorkers: Number(nw),
  };
}

export interface LobbyChoice {
  gameID: string;
  type: string;
  map: string;
  mode: string;
  numClients: number;
  maxPlayers: number;
  /** Trusted-only lobby (GameConfig.trusted): guests and new accounts are refused. */
  trusted: boolean;
  /** ms until it starts, by the server's clock; undefined = not counting down */
  startsInMs?: number;
}

/** One snapshot of the public lobby list. */
export function fetchLobbies(target: TargetInfo): Promise<LobbyChoice[]> {
  return new Promise((resolve, reject) => {
    const worker = `w${Math.floor(Math.random() * target.numWorkers)}`;
    const ws = new WebSocket(
      `${target.wsOrigin}/${worker}/lobbies?platform=web`,
      { headers: { Origin: target.httpOrigin } },
    );
    ws.binaryType = "arraybuffer";
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("lobby list timeout"));
    }, 15_000);
    ws.on("message", (data: ArrayBuffer) => {
      let msg;
      try {
        msg = decodeLobbyMessage(new Uint8Array(data));
      } catch (e) {
        return;
      }
      if (msg.type !== "full") return;
      clearTimeout(timer);
      ws.close();
      const out: LobbyChoice[] = [];
      for (const [type, games] of Object.entries(msg.games)) {
        for (const g of (games ?? []) as PublicGameInfo[]) {
          out.push({
            gameID: g.gameID,
            type,
            map: String(g.gameConfig?.gameMap ?? "?"),
            mode: String(g.gameConfig?.gameMode ?? "?"),
            numClients: g.numClients,
            maxPlayers: g.gameConfig?.maxPlayers ?? 0,
            trusted: g.gameConfig?.trusted === true,
            startsInMs:
              g.startsAt !== undefined
                ? g.startsAt - msg.serverTime
                : undefined,
          });
        }
      }
      resolve(out);
    });
    ws.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/**
 * Lobbies a person would click right now: public FFA/Team, counting down
 * (the head of each queue — what the homepage shows), with room, and not
 * about to start in the next few seconds.
 */
export function joinable(
  lobbies: LobbyChoice[],
  types: readonly string[] = ["ffa", "team", "special"],
): LobbyChoice[] {
  // Trusted-only lobbies are fine: the bot accounts are Verified (trusted).
  return lobbies.filter(
    (l) =>
      types.includes(l.type) &&
      l.startsInMs !== undefined &&
      // The Node dev server counts down from 5 s; prod from 2 min.
      l.startsInMs > 1_200 &&
      (l.maxPlayers === 0 || l.numClients < l.maxPlayers),
  );
}
