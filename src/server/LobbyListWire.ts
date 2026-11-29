// The public lobby list as browsers receive it on /lobbies: the sanitising of
// the internal lobby entries and the full-vs-counts frame choice. Pure, so the
// Node WorkerLobbyService and the Cloudflare LobbyDirectory send the very same
// frames.

import type { GameConfig } from "@openfront/engine-api/Schemas";
import type {
  PublicGameInfo,
  PublicGames,
  PublicLobbyMessage,
} from "@openfront/shared/WireSchemas";
import { encodeLobbyMessage } from "@openfront/shared/ZbinWire";
import type { InternalGameInfo, InternalPublicGames } from "./IPCBridgeSchema";

// The game config advertised for a listed private lobby: everything the
// host configured minus host-only fields. The server already rejects
// enabling the whitelist or host cheats while listed; stripping them here
// just keeps host-only data off the wire. A new host-only GameConfig field
// must be added to this delete list.
export function publicLobbyGameConfig(gc: GameConfig): GameConfig {
  const sanitized = { ...gc };
  delete sanitized.allowedPublicIds;
  delete sanitized.nameReveals;
  delete sanitized.nameRevealPublicIds;
  delete sanitized.hostCheats;
  delete sanitized.pool;
  return sanitized;
}

// Strips worker/master-internal fields (creatorID, createdAt, queuedAt)
// before lobby info is sent to browser clients, converting
// InternalGameInfo to the browser-facing PublicGameInfo.
export function sanitizePublicGames(
  games: InternalPublicGames["games"],
): PublicGames["games"] {
  const sanitized: PublicGames["games"] = {};
  for (const [type, list] of Object.entries(games) as [
    keyof PublicGames["games"],
    InternalGameInfo[],
  ][]) {
    sanitized[type] = list.map(
      ({
        creatorID: _creatorID,
        createdAt: _createdAt,
        queuedAt: _queuedAt,
        ...rest
      }): PublicGameInfo => rest,
    );
  }
  return sanitized;
}

/**
 * Chooses each broadcast's frame: a full snapshot when anything a client
 * renders changed since the last full, else a counts-only delta. One per
 * subscriber feed.
 */
export class LobbyListFrames {
  // Fingerprint (sorted per-lobby JSON of everything clients receive except
  // player counts) of the last full we broadcast, or null if we've never
  // broadcast one. When it changes we send a fresh full; otherwise a
  // counts-only delta is enough. Null (not "") is used so that an
  // empty-lobby first broadcast still emits a full.
  private lastFullGameIds: string | null = null;

  /** Forces the next broadcast to be a full (e.g. the active flag flipped). */
  resetFull(): void {
    this.lastFullGameIds = null;
  }

  /** The snapshot a newly connected client is primed with. */
  fullMessage(
    publicGames: InternalPublicGames,
    gitCommit: string,
    active: boolean,
  ): PublicLobbyMessage {
    return {
      type: "full",
      serverTime: publicGames.serverTime,
      games: sanitizePublicGames(publicGames.games),
      gitCommit,
      active,
    };
  }

  /** The next broadcast's message (full or counts). */
  nextMessage(
    publicGames: InternalPublicGames,
    gitCommit: string,
    active: boolean,
  ): PublicLobbyMessage {
    // Per-lobby token is the JSON of exactly what clients receive, minus the
    // player count: hosted lobbies can change config without a gameID
    // change, and anything a client could render must trigger a fresh full.
    // Fingerprinting the sanitized payload keeps "what forces a full" and
    // "what clients see" from drifting apart.
    const sanitizedGames = sanitizePublicGames(publicGames.games);
    const lobbyTokens: string[] = [];
    for (const list of Object.values(sanitizedGames)) {
      for (const lobby of list) {
        // JSON.stringify drops undefined-valued keys, excluding the count.
        lobbyTokens.push(JSON.stringify({ ...lobby, numClients: undefined }));
      }
    }
    lobbyTokens.sort();
    const fingerprint = lobbyTokens.join(",");
    if (fingerprint !== this.lastFullGameIds) {
      this.lastFullGameIds = fingerprint;
      return {
        type: "full",
        serverTime: publicGames.serverTime,
        games: sanitizedGames,
        gitCommit,
        active,
      };
    }
    const counts: Record<string, number> = {};
    for (const list of Object.values(publicGames.games)) {
      for (const lobby of list) {
        counts[lobby.gameID] = lobby.numClients;
      }
    }
    return { type: "counts", serverTime: publicGames.serverTime, counts };
  }
}

/** The binary frame for a lobby-list message. */
export function encodeLobbyListFrame(msg: PublicLobbyMessage): Uint8Array {
  return encodeLobbyMessage(msg);
}
