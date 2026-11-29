// The one-time welcome bonus every real Frontliner account is paid at its
// first sign-in (edge/src/core/economy/welcome.ts is the authority; the
// client's sign-in prompt and toast quote it). Its own module so the homepage
// can read it without the reward tables.

/** CAPS paid once per account (never to bots or linked alts). */
export const WELCOME_BONUS_CAPS = 3_000;
