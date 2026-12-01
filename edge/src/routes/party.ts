// Party sockets (edge/src/party): a party's room and an account's invite
// inbox. Both are plain stub.fetch forwards of the upgrade, as lobby.ts
// does; the DOs accept with the hibernation API. A malformed id is refused
// here, before a Durable Object is ever created for it.

import {
  PartyIdSchema,
  PublicIdSchema,
} from "@openfront/shared/party/PartySchemas";
import { partyRoomStub, userInboxStub } from "../core/contracts";
import { json, type RequestContext, type Router } from "../http";

/** The header the Worker sets to tell the UserInbox whose inbox it is. */
export const INBOX_OWNER_HEADER = "x-inbox-owner";

function isUpgrade(req: Request): boolean {
  return req.headers.get("upgrade")?.toLowerCase() === "websocket";
}

async function partySocket(c: RequestContext): Promise<Response> {
  if (!isUpgrade(c.req)) {
    return json({ error: "Expected a WebSocket upgrade" }, 426);
  }
  const id = c.params.id ?? "";
  if (!PartyIdSchema.safeParse(id).success) {
    return json({ code: "invalid_party" }, 400);
  }
  return partyRoomStub(c.env, id).fetch(c.req);
}

async function inboxSocket(c: RequestContext): Promise<Response> {
  if (!isUpgrade(c.req)) {
    return json({ error: "Expected a WebSocket upgrade" }, 426);
  }
  const publicId = c.params.publicId ?? "";
  if (!PublicIdSchema.safeParse(publicId).success) {
    return json({ code: "invalid_public_id" }, 400);
  }
  // A fresh header set: the owner is the path's, never a client's header.
  const headers = new Headers(c.req.headers);
  headers.set(INBOX_OWNER_HEADER, publicId);
  return userInboxStub(c.env, publicId).fetch(
    new Request(c.req.url, { method: c.req.method, headers }),
  );
}

export function register(r: Router): void {
  r.get("/papi/party/:id/ws", partySocket);
  r.get("/papi/inbox/:publicId/ws", inboxSocket);
}
