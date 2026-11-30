// CrazyGames "Room data": the portal shows friends which room a player is in
// and whether they can join it (updateRoom / leftRoom). Main reports every
// lobby change here; identical reports are sent once.

import { crazyGamesSDK } from "./CrazyGamesSDK";
import { gamePortal } from "./GamePortal";

// undefined: nothing sent yet, so the first "no room" still goes out (a
// started game is left by reloading the page, never through Main).
let last: string | undefined;

/** `null`: back in the menu (no room). */
export function syncPortalRoom(
  room: { gameID: string; joinable: boolean } | null,
): void {
  if (gamePortal.name() !== "crazygames") return;
  const signature = room === null ? "" : `${room.gameID}:${room.joinable}`;
  if (signature === last) return;
  last = signature;
  if (room === null) void crazyGamesSDK.leftRoom();
  else void crazyGamesSDK.updateRoom(room.gameID, room.joinable);
}
