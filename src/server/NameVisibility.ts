import { GameMode } from "@openfront/engine-api/game/GameTypes";
import { ClientID, GameConfig } from "@openfront/engine-api/Schemas";
import { ANON_WORDS } from "@openfront/shared/AnonNames";
import { GameInfo, WireGameStartInfo } from "@openfront/shared/WireSchemas";
import { Client } from "./Client";

// Who may see whose real identity, and what each viewer is shown instead.
//
// The NameVisibility rules are display-only: they shape the per-viewer wire
// payloads (the lobby roster and the start message), never the simulation or
// the archived record, so they cannot desync (see #4426). friendsLookup is
// the one thing here the simulation does read — start() writes its result
// into gameStartInfo.players[].friends, which feeds team assignment — which
// is why it takes no viewer and is identical on every client. The one
// per-viewer clanTag (startInfoFor's teammate tags) is only sent when every
// human carries a server-pinned team, so assignTeams never reads it.

// What the rules read from the game. Thunks rather than values: the config
// is edited in the lobby and the roster grows, and both are read at the
// moment a payload is built.
export interface NameVisibilityView {
  gameID: string;
  config: () => Pick<
    GameConfig,
    | "anonymizeNames"
    | "nameReveals"
    | "nameRevealPublicIds"
    | "gameMode"
    | "disableClanTags"
  >;
  // Every client that ever joined, in join order.
  clients: () => ReadonlyMap<ClientID, Client>;
  // The client's pinned matchmade team, or undefined outside one.
  teamIndex: (client: Client) => number | undefined;
  // The team the server pinned this client to at start in an anonymized,
  // non-matchmade Team game (GameServer.anonTeamPins), or undefined. Only set
  // when EVERY human of the game is pinned. Deliberately separate from
  // teamIndex: it shares the clan tag with teammates, never their real name.
  anonTeamPin: (clientID: ClientID) => number | undefined;
}

// Per-client random draw made once, when the client is first seen (join):
// `slot` picks its anonymous name and place in the anonymized lobby roster
// (through each viewer's own permutation, see anonName). Random rather than
// join-order so neither the names nor the roster order give away who joined
// when.
interface AnonSeat {
  slot: number;
}

export type LobbyClient = NonNullable<GameInfo["clients"]>[number];

export class NameVisibility {
  private readonly seats = new Map<ClientID, AnonSeat>();
  // Secret per-viewer slot -> word permutations (see anonName).
  private readonly permutations = new Map<string, number[]>();

  constructor(private readonly view: NameVisibilityView) {}

  // Draws the client's anonymous-name slot and roster position. Called at
  // join; also run lazily by every reader, so a client is never unseated.
  // Idempotent: a client keeps its seat (and so its name) for the whole game,
  // lobby and in-game alike, across reconnects.
  seat(clientID: ClientID): AnonSeat {
    const existing = this.seats.get(clientID);
    if (existing !== undefined) return existing;
    const used = new Set<number>();
    for (const s of this.seats.values()) used.add(s.slot);
    // A random free slot among the bare words first (round 0), widening by a
    // whole round only once they are all taken. Distinct slots are what keep
    // names unique within one viewer's view (see anonName).
    const span =
      ANON_WORDS.length * (Math.floor(used.size / ANON_WORDS.length) + 1);
    const free: number[] = [];
    for (let i = 0; i < span; i++) if (!used.has(i)) free.push(i);
    const seat: AnonSeat = {
      slot: free[Math.floor(Math.random() * free.length)],
    };
    this.seats.set(clientID, seat);
    return seat;
  }

  // anonymizeNames: only players the host granted (nameReveals, or by account via
  // nameRevealPublicIds) see real names. Nobody is exempt by default, not even the
  // host, until he grants them.
  private viewerSeesAllNames(viewer: ClientID | undefined): boolean {
    if (viewer === undefined) return false;
    const config = this.view.config();
    if (config.nameReveals?.includes(viewer) ?? false) return true;
    // Resolve the per-game clientID to its stable account publicId so a host that
    // only knows publicIds (the admin bot) can grant reveal access at create_game.
    const publicId = this.view.clients().get(viewer)?.publicId;
    return (
      publicId !== undefined &&
      (config.nameRevealPublicIds?.includes(publicId) ?? false)
    );
  }

  // Same (viewer, target) -> same name in the lobby and in-game.
  //
  // The target's slot is drawn at random when it joins (seat) and kept for the
  // whole game, so late joiners never shift existing names and nothing says
  // who joined when. Each viewer then maps slots to words through its OWN
  // secret random permutation (rankOf), drawn on the server and never sent.
  // A plain rotation seeded by the public clientID let anyone recompute what
  // every other viewer sees (and so match names shown on a stream to
  // players); an independent permutation per viewer gives nothing to match.
  // Distinct slots map to distinct ranks, so within one viewer's view no two
  // players share a name.
  anonName(viewer: ClientID | undefined, target: ClientID): string {
    const rank = this.rankOf(viewer, target);
    const word = ANON_WORDS[rank % ANON_WORDS.length];
    const round = Math.floor(rank / ANON_WORDS.length);
    return round === 0 ? word : `${word}${round}`;
  }

  // The target's secret position in this viewer's view: drives both its
  // anonymous name and its place in the anonymized lobby roster. Unique per
  // target for a given viewer, independent between viewers.
  private rankOf(viewer: ClientID | undefined, target: ClientID): number {
    const slot = this.seat(target).slot;
    const perm = this.permutationFor(this.viewKey(viewer));
    return (
      Math.floor(slot / ANON_WORDS.length) * ANON_WORDS.length +
      perm[slot % ANON_WORDS.length]
    );
  }

  // Whose permutation a viewer uses. A matchmade viewer shares its TEAM's, so
  // teammates (who already see each other's real names) call opponents by the
  // same fake name. Everyone else gets their own. Viewer-less callers (the
  // /api/game/:id and link-preview routes) share one public permutation that
  // no player's screen uses, so what they show can't be matched to a stream.
  private viewKey(viewer: ClientID | undefined): string {
    if (viewer === undefined) return "public";
    const client = this.view.clients().get(viewer);
    const team = client === undefined ? undefined : this.view.teamIndex(client);
    return team === undefined ? `viewer:${viewer}` : `team:${team}`;
  }

  private permutationFor(key: string): number[] {
    let perm = this.permutations.get(key);
    if (perm === undefined) {
      perm = Array.from({ length: ANON_WORDS.length }, (_, i) => i);
      for (let i = perm.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [perm[i], perm[j]] = [perm[j], perm[i]];
      }
      this.permutations.set(key, perm);
    }
    return perm;
  }

  // Teammates in a matchmade game. Anonymizing a player from their own team makes
  // the team unplayable — you cannot coordinate with someone you cannot identify —
  // so a pinned team sees itself, exactly as a player already sees themselves.
  // Only PINNED teams: those are assigned server-side, so the server knows them
  // here. A team game that groups by clanTag/friends is resolved on the clients,
  // and the server has no answer to give.
  private sameMatchmadeTeam(
    viewer: ClientID | undefined,
    target: ClientID,
  ): boolean {
    if (viewer === undefined) return false;
    const clients = this.view.clients();
    const viewerClient = clients.get(viewer);
    const targetClient = clients.get(target);
    if (viewerClient === undefined || targetClient === undefined) return false;
    const viewerTeam = this.view.teamIndex(viewerClient);
    return (
      viewerTeam !== undefined &&
      viewerTeam === this.view.teamIndex(targetClient)
    );
  }

  // The reveal reasons that predate teammate visibility: names are not
  // anonymized at all, the viewer is looking at themselves, or the host granted
  // reveal access (nameReveals). Split out because these carry the FULL identity,
  // while a teammate reveal is deliberately narrower — see lobbyClients.
  seesRealBeyondTeam(viewer: ClientID | undefined, target: ClientID): boolean {
    return (
      !this.view.config().anonymizeNames ||
      target === viewer ||
      this.viewerSeesAllNames(viewer)
    );
  }

  // Whether the viewer should see the target's real identity: names aren't
  // anonymized, when looking at themselves, when on the same pinned team, or when
  // the host granted the viewer reveal access (nameReveals).
  seesReal(viewer: ClientID | undefined, target: ClientID): boolean {
    return (
      this.seesRealBeyondTeam(viewer, target) ||
      this.sameMatchmadeTeam(viewer, target)
    );
  }

  // Per-viewer start info. `real` is the game's own start info and is never
  // touched, so the archived record keeps real identities; `wire` is the
  // shared copy clients receive (clan tags already stripped when the lobby
  // disables them). clanTag and friends feed the deterministic team
  // assignment (TeamAssignment.ts) for every UNPINNED player, so for those
  // they must be identical on every client, never per-viewer, or clients
  // desync: friends are blanked for everyone, and clanTag too unless every
  // human is pinned. Only the username of players this viewer can't see is
  // anonymized, and their cosmetics hidden, neither of which the simulation
  // reads.
  //
  // Teammate tags: in an anonymized Team game the server pins every human
  // to a team at start (GameServer.anonTeamPins, computed from the REAL tags
  // so clan-mates play together). A pinned player's clanTag never reaches
  // assignTeams, so it may differ per viewer: each viewer gets the real tag
  // of their own pinned team (themselves included) and null for everyone
  // else. Usernames stay anonymized between teammates — only the tag is
  // shared.
  //
  // Exception: admins in FFA get the real clan tags (the display pipeline then
  // shows them everywhere) so they can spot teaming live. Safe ONLY in FFA —
  // that mode never runs assignTeams, so clanTag never reaches the simulation,
  // and the desync hash (Player.hash) excludes names. Gated on FFA, NOT
  // disableClanTags: a Team game with tags disabled DOES assign teams by
  // clanTag, so a per-viewer reveal there would desync.
  startInfoFor(
    viewer: ClientID,
    isAdmin: boolean,
    real: WireGameStartInfo,
    wire: WireGameStartInfo,
  ): WireGameStartInfo {
    const config = this.view.config();
    const revealClanTags = isAdmin && config.gameMode === GameMode.FFA;
    if (!config.anonymizeNames) {
      return revealClanTags ? real : wire;
    }
    const viewerPin = this.view.anonTeamPin(viewer);
    return {
      ...wire,
      players: wire.players.map((p, i) => {
        const seesReal = this.seesReal(viewer, p.clientID);
        // A teammate reveal is narrower (see lobbyClients): the card, but
        // not the publicId that opens the player's whole profile.
        const teammateOnly =
          seesReal && !this.seesRealBeyondTeam(viewer, p.clientID);
        return {
          ...p,
          username: seesReal ? p.username : this.anonName(viewer, p.clientID),
          clanTag: revealClanTags
            ? real.players[i].clanTag
            : viewerPin !== undefined &&
                this.view.anonTeamPin(p.clientID) === viewerPin
              ? // wire, not real: still null when the lobby disables tags.
                p.clanTag
              : null,
          friends: undefined,
          cosmetics: seesReal ? p.cosmetics : undefined,
          // The card names the player as surely as their name does.
          card: !seesReal
            ? undefined
            : teammateOnly
              ? withoutPublicId(p.card)
              : p.card,
        };
      }),
    };
  }

  // The lobby roster as `viewer` may see it. Everyone connected, spectators
  // included and flagged: they are not in the simulation, but the lobby is
  // the same view for them as for a player — filtering them out emptied the
  // roster of a lobby they were alone in. Omitting the viewer (the HTTP
  // /api/game/:id and link-preview routes) anonymizes all names when the
  // option is on.
  //
  // anonymizeNames (the streamer lobby): nothing on the roster may say who is
  // who or who teams with whom, for ANY viewer, host and self included. So no
  // entry carries a clanTag, friends or teamIndex, and the roster is in each
  // order secret to each viewer (stable across the per-second updates, a
  // newcomer lands anywhere) instead of join order.
  lobbyClients(
    viewer: ClientID | undefined,
    active: readonly Client[],
  ): LobbyClient[] {
    const friendsFor = friendsLookup(active);
    const config = this.view.config();
    const anon = config.anonymizeNames ?? false;
    const hideClanTags = anon || (config.disableClanTags ?? false);
    // Each viewer gets its own secret order (rankOf), so a streamer's own row
    // on stream can't be matched to the same position in anyone else's list.
    const roster = anon
      ? [...active].sort(
          (a, b) =>
            this.rankOf(viewer, a.clientID) - this.rankOf(viewer, b.clientID),
        )
      : active;
    return roster.map((c) => {
      if (!this.seesReal(viewer, c.clientID)) {
        return {
          username: this.anonName(viewer, c.clientID),
          clanTag: null,
          clientID: c.clientID,
          spectator: c.spectator || undefined,
          teamIndex: anon ? undefined : this.view.teamIndex(c),
        };
      }
      // A TEAMMATE reveal is deliberately narrower than the others. Seeing a
      // teammate's clanTag and friends would hand out more than the identity
      // needed to coordinate: `friends` in particular names a THIRD party —
      // the viewer would learn their teammate is friends with a specific
      // still-anonymized opponent, which the host never granted. The wider
      // reveals (self, or host-granted nameReveals) keep the full payload.
      const teammateOnly =
        config.anonymizeNames && !this.seesRealBeyondTeam(viewer, c.clientID);
      return {
        username: c.username,
        clanTag: teammateOnly || hideClanTags ? null : (c.clanTag ?? null),
        clientID: c.clientID,
        friends: anon ? undefined : friendsFor(c),
        spectator: c.spectator || undefined,
        teamIndex: anon ? undefined : this.view.teamIndex(c),
        // Only beside a real name — the anonymized branch above omits it, as a
        // level beside an anonymous name would point out the veterans. Kept on
        // a teammate reveal: it describes the teammate alone.
        levelBadge: c.wireLevelBadge,
        // Only beside a real name, like levelBadge. Client.card is the card
        // resolveCard checked at join, so its background is owned, in the
        // catalogue, and the player owns the card; the join message's
        // cosmetics never reach it.
        cardBackground: c.card?.background,
      };
    });
  }
}

// Maps each active client's publicId-based friends list to in-game
// clientIDs, dropping friends not present in this game. Returns undefined
// when no friends are present so the field can be omitted from the wire
// payload.
export function friendsLookup(
  active: readonly Client[],
): (client: Client) => ClientID[] | undefined {
  const publicIdToClientID = new Map<string, ClientID>();
  for (const c of active) {
    // Spectators are not in the simulation, and friends feed team assignment —
    // a player befriending a caster would be teamed with a clientID that never
    // spawns.
    if (c.publicId && !c.spectator)
      publicIdToClientID.set(c.publicId, c.clientID);
  }
  return (client: Client) => {
    const friendClientIDs = client.friends
      .map((pid) => publicIdToClientID.get(pid))
      .filter((id): id is ClientID => id !== undefined);
    return friendClientIDs.length > 0 ? friendClientIDs : undefined;
  };
}

function withoutPublicId<T extends { publicId?: string }>(
  card: T | undefined,
): Omit<T, "publicId"> | undefined {
  if (card === undefined) return undefined;
  const rest = { ...card };
  delete rest.publicId;
  return rest;
}
