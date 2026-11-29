// The client's welcome-bonus prompt rules (src/client/WelcomePrompt.ts): who
// is a guest, when the sign-in prompt may open (once a session, once a day),
// and when the "+3,000 CAPS" toast celebrates a paid bonus.

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { describe, expect, it } from "vitest";
import {
  isGuest,
  WELCOME_BONUS_CAPS,
  WELCOME_PROMPT_EVERY_MS,
  welcomeBonusText,
  welcomePromptDue,
  welcomeToastDue,
} from "../../../src/client/WelcomePrompt";

const me = (user: UserMeResponse["user"]) =>
  ({ user, player: { publicId: "p" } }) as unknown as UserMeResponse;

describe("welcome prompt", () => {
  it("quotes the server's bonus", () => {
    expect(WELCOME_BONUS_CAPS).toBe(3000);
    expect(welcomeBonusText()).toBe("3,000");
  });

  it("a guest is signed out, or signed in with no linked identity", () => {
    expect(isGuest(false)).toBe(true);
    expect(isGuest(me({}))).toBe(true);
    expect(
      isGuest(
        me({
          discord: {
            id: "1",
            avatar: null,
            username: "d",
            global_name: null,
            discriminator: "0",
          },
        }),
      ),
    ).toBe(false);
    // Auth not resolved yet: nothing to prompt.
    expect(isGuest(null)).toBe(false);
  });

  it("opens at most once a session and once a day", () => {
    const now = 1_800_000_000_000;
    expect(welcomePromptDue(null, false, now)).toBe(true);
    expect(welcomePromptDue(null, true, now)).toBe(false);
    expect(welcomePromptDue(now - 60_000, false, now)).toBe(false);
    expect(
      welcomePromptDue(now - WELCOME_PROMPT_EVERY_MS + 1, false, now),
    ).toBe(false);
    expect(welcomePromptDue(now - WELCOME_PROMPT_EVERY_MS, false, now)).toBe(
      true,
    );
    // A clock set back: shown again rather than never.
    expect(welcomePromptDue(now + 86_400_000, false, now)).toBe(true);
  });

  it("toasts a freshly paid bonus once", () => {
    const now = 1_800_000_000_000;
    const bonus = { caps: 3000, at: now - 5_000 };
    expect(welcomeToastDue(bonus, null, now)).toBe(true);
    expect(welcomeToastDue(bonus, String(bonus.at), now)).toBe(false);
    expect(welcomeToastDue(null, null, now)).toBe(false);
    expect(welcomeToastDue(undefined, null, now)).toBe(false);
    expect(welcomeToastDue({ caps: 0, at: now }, null, now)).toBe(false);
    // Paid long ago (an old account in a new browser): no toast.
    expect(
      welcomeToastDue({ caps: 3000, at: now - 2 * 86_400_000 }, null, now),
    ).toBe(false);
  });
});
