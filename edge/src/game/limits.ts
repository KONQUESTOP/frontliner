// Per-socket and per-room limits for the GameRoom (security audit #2, #3,
// #10, #13). Incoming WebSocket frames are billed (20:1 against the free
// plan's 100k DO requests a day) and a room has 128 MB, so on the edge every
// frame type has a budget, and running out of one CLOSES the socket: a
// dropped frame is still billed, so dropping alone protects nothing.
//
// The buckets are generous next to what the real client sends (a ping every
// 5 s, a hash every 10 turns, a live-stats snapshot every ~10 s, one winner
// vote), and large enough for a rejoining client catching up on a long game
// (its hashes arrive in a burst). Intents keep the Node limits on top
// (ClientMsgRateLimiter: 10/s and 150/min dropped, oversized kicked).

import type { ClientID } from "@openfront/engine-api/Schemas";
import {
  ClientMsgRateLimiter,
  type RateLimitResult,
} from "src/server/ClientMsgRateLimiter";

/** A frame type's budget: `burst` at once, refilled at `perSecond`. */
export interface FrameBudget {
  burst: number;
  perSecond: number;
}

export const FRAME_BUDGETS: Record<string, FrameBudget> = {
  ping: { burst: 20, perSecond: 1 },
  hash: { burst: 3000, perSecond: 5 },
  intent: { burst: 300, perSecond: 10 },
  winner: { burst: 5, perSecond: 0.01 },
  live_stats: { burst: 30, perSecond: 0.5 },
  report: { burst: 20, perSecond: 0.1 },
  spectate: { burst: 10, perSecond: 0.2 },
  rejoin: { burst: 10, perSecond: 0.1 },
};
/** Any frame at all, whatever its type. */
export const ALL_FRAMES_BUDGET: FrameBudget = { burst: 3500, perSecond: 15 };
/** Unknown types (the schema rejects them before this, but be safe). */
const OTHER_BUDGET: FrameBudget = { burst: 10, perSecond: 0.1 };
/** Bytes one client may send over the whole game. */
export const MAX_CLIENT_BYTES = 3 * 1024 * 1024;

/**
 * Seats one IP may hold in a private or matchmade game (audit #10); public
 * games keep GameServer's 3. Each seat may send MAX_CLIENT_BYTES, so this
 * also bounds what one person can push toward MAX_RETAINED_INTENT_BYTES.
 */
export const MAX_SEATS_PER_IP = 3;
/** Intent history a room keeps before it ends the game (audit #10). */
export const MAX_RETAINED_INTENT_BYTES = 24 * 1024 * 1024;
/**
 * Winner votes before this turn are ignored (audit #4): no credit is given
 * for a game under 3 minutes anyway (ingest), and a vote cast at turn 5 is
 * not a game result.
 */
export const MIN_WINNER_VOTE_TURN = 1800;

class Bucket {
  private tokens: number;
  private at: number;
  constructor(
    private readonly budget: FrameBudget,
    now: number,
  ) {
    this.tokens = budget.burst;
    this.at = now;
  }
  take(now: number): boolean {
    this.tokens = Math.min(
      this.budget.burst,
      this.tokens + ((now - this.at) / 1000) * this.budget.perSecond,
    );
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

interface ClientBudget {
  all: Bucket;
  byType: Map<string, Bucket>;
  bytes: number;
}

/** The GameServer's msgRateLimiter on the edge (one per room). */
export class EdgeMsgRateLimiter {
  private readonly clients = new Map<ClientID, ClientBudget>();
  private readonly node = new ClientMsgRateLimiter();

  constructor(private readonly now: () => number = Date.now) {}

  check(clientID: ClientID, type: string, bytes: number): RateLimitResult {
    const now = this.now();
    let c = this.clients.get(clientID);
    if (c === undefined) {
      c = {
        all: new Bucket(ALL_FRAMES_BUDGET, now),
        byType: new Map(),
        bytes: 0,
      };
      this.clients.set(clientID, c);
    }
    c.bytes += bytes;
    if (c.bytes > MAX_CLIENT_BYTES) return "kick";
    if (!c.all.take(now)) return "kick";
    let b = c.byType.get(type);
    if (b === undefined) {
      b = new Bucket(FRAME_BUDGETS[type] ?? OTHER_BUDGET, now);
      c.byType.set(type, b);
    }
    if (!b.take(now)) return "kick";
    return this.node.check(clientID, type, bytes);
  }
}

/**
 * The address the room keys per-IP rules on (3 sockets per IP in public
 * games, pending sockets, the winner vote's unique IPs): IPv4 as is, IPv6
 * cut to its /56, so rotating addresses inside one allocation does not
 * count as many people (audit #16). "::" forms are expanded first.
 */
export function roomIp(ip: string): string {
  if (!ip.includes(":")) return ip;
  const groups = expandIpv6(ip);
  if (groups === null) return ip;
  const g3 = groups[3] & 0xff00;
  return `${groups
    .slice(0, 3)
    .map((g) => g.toString(16))
    .join(":")}:${g3.toString(16)}::`;
}

function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const zone = addr.indexOf("%");
  if (zone >= 0) addr = addr.slice(0, zone);
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(addr);
  if (v4 !== null) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    addr =
      addr.slice(0, v4.index) +
      `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail =
    halves.length === 2 && halves[1] !== "" ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 0) return null;
  const parts = [...head, ...Array<string>(fill).fill("0"), ...tail];
  const out: number[] = [];
  for (const p of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
    out.push(parseInt(p, 16));
  }
  return out;
}
