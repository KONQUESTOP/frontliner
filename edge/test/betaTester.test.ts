// The exclusive beta tester rewards: one admin grant of the Beta Tester skin
// (scripts/frontliner/grantBeta.ts) also gives the Beta crown, which /users/@me
// lists as a flare so the join check accepts it. Nothing else grants either.

import { BETA_SKIN_ID, skinFlare } from "@openfront/shared/FrontlinerCatalog";
import { BETA_CROWN_ID } from "@openfront/shared/FrontlinerCosmetics";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";
const ADMIN = authHeaders("test-admin-api-key");
const REQUEST_ID = "6f0c2c1e-9a4b-8d3e-a1f2-0b9c8d7e6f5a";

async function flares(u: TestUser): Promise<string[]> {
  const res = await SELF.fetch(`${BASE}/papi/users/@me`, {
    headers: authHeaders(await tokenFor(u)),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { player: { flares: string[] } };
  return body.player.flares;
}

async function grantBeta(u: TestUser) {
  const res = await SELF.fetch(`${BASE}/papi/admin/grant`, {
    method: "POST",
    headers: { ...ADMIN, "content-type": "application/json" },
    body: JSON.stringify({
      publicId: u.publicId,
      skin: BETA_SKIN_ID,
      requestId: REQUEST_ID,
      note: "beta tester feedback",
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { applied: boolean };
}

describe("beta tester rewards", () => {
  it("a new account has neither the skin nor the crown", async () => {
    const f = await flares(await createUser());
    expect(f).not.toContain(skinFlare(BETA_SKIN_ID));
    expect(f).not.toContain(`crown:${BETA_CROWN_ID}`);
  });

  it("one grant of the skin gives the skin and the crown, once", async () => {
    const u = await createUser();
    expect((await grantBeta(u)).applied).toBe(true);
    const f = await flares(u);
    expect(f).toContain(skinFlare(BETA_SKIN_ID));
    expect(f).toContain(`crown:${BETA_CROWN_ID}`);
    // Granting again with the same request id changes nothing.
    expect((await grantBeta(u)).applied).toBe(false);
  });
});
