# Boot Camp

Frontliner's 2-minute tutorial. It replaces the onboarding tutorial proposal that used to live in `docs/OnboardingTutorial.md`.

## Status

**Phase 1 (client only, zero engine changes): built, not yet released.**

- The overlay is on: `USE_BOOT_CAMP = true` in `src/client/hud/layers/OnboardingOverlay.ts`. The old onboarding overlay (`src/client/hud/Onboarding.ts`, `onboarding.*` keys) is still there behind the flag. Remove it, the flag and the `onboarding` block in `en.json` after a week of stable funnel data.
- A headless WebKit bot has won the whole run at 1190x650, 821x462 and 375x812 (touch), in about 52 s each time.
- Partly exercised so far: the silo-charging and boat en-route fast-forward beats, the Incoming banner and the Regroup countdown. They only flashed by, or never fired, in the bot runs.

**Phase 2 (needs owner sign-off): not started.**

- A one-time Common crate ticket for signed-in players (edge `LedgerReason "tutorial"`).
- A "Proving Ground" land piece in the Locker.
- An events endpoint.

**Owner decision needed:** `FRONTLINER_PORTAL_BOOTCAMP_AUTOSTART` in `src/client/PortalTutorial.ts` is wired but `false`. Turning it on drops new portal players straight into Boot Camp, which CrazyGames' guidance favours. The owner's rule from 2026-11-30 (`FRONTLINER_NO_AUTO_TUTORIAL = true`) keeps portal players on the home screen.

## Names

| Thing                          | Player-facing name                                           |
| ------------------------------ | ------------------------------------------------------------ |
| The tutorial                   | Boot Camp                                                    |
| Its map and scenario           | Proving Ground (`map.tutorial`)                              |
| The narrator                   | Rook, an original drill officer (`RookIcon.ts`, our own SVG) |
| The player                     | Frontliner                                                   |
| West nation (the silo)         | Rustwall Pact, pinned rust `#d9602b`                         |
| East nation (port and warship) | Tidebreaker Fleet, pinned magenta `#b0307a`                  |
| The player's colour            | Frontliner cyan `#22e1ff`                                    |
| The 22-step side panel         | Field Guide (it used to say TUTORIAL too)                    |

The rival names come from `resources/maps/tutorial/manifest.json`. The colours are pinned client-side in `ThemeProvider.tutorialColor()`.

## Steps

The game is paused on every card until the player acts (`PauseGameIntentEvent`). The gate in `Transport.ts` unpauses and then lets the expected action through. Anything else gets a shake and a nudge. The player can't lose: if nothing has progressed for 45 s, or the player holds 0 tiles, a 3-2-1 Regroup restarts the run.

| #   | Step            | Player does                                        | Done when                           | Result line                             |
| --- | --------------- | -------------------------------------------------- | ----------------------------------- | --------------------------------------- |
| 0   | Briefing        | Deploy (or Skip)                                   | Deploy clicked                      |                                         |
| 1   | Drop in         | Spawn inside the ring (`SPAWN_ZONE` 98,98 r15)     | own tiles > 0                       | "Landed."                               |
| 2   | Push the line   | Attack free land                                   | 150 tiles, or 3 expansions finished | "Land {before} → {after}"               |
| 3   | Your army       | Move the slider, or "Set 40%"                      | ratio ≥ 0.35, or the button         | "Max army …" chip                       |
| 4   | Take the silo   | Attack Rustwall (any tile), or free land toward it | Rustwall has 0 tiles                | "Rustwall Pact defeated · +{gold} gold" |
| 5   | Launch          | Pick the atom bomb, aim it at the Tidebreaker port | the bomb has detonated              | "Direct hit. Their fleet is gone."      |
| 6   | Cross the water | Boat to Tidebreaker, then attack                   | the tutorial win fires              | the end card                            |

Beats inside a step share one progress segment, so the 6-segment bar never goes backwards:

- **5a charging:** fast-forward while the captured silo reloads.
- **5b pick:** the atom bomb button.
- **5c aim:** the ring on the port.
- **6a boat:** the coast.
- **6b en route:** fast-forward while the boat sails.
- **6c push:** ashore.

The end card is "Stripes earned". It shows Time, Land taken and Rivals beaten, a local "Recruit" badge and the credit line. It sets `fl_bootcamp_done` and calls `happytime()`. Its buttons are:

- Play a quick match
- Main menu
- Replay Boot Camp

## Entry points and exits

- **Home chip:** "New? Boot Camp · 2 min" (`ftut.chip_home`) sits under PLAY SOLO (`GameModeSelector.ts`). It shows while games played < 5 (`TUTORIAL_CARD_MAX_GAMES`) and Boot Camp isn't done.
- **First-visit offer:** `BootCampOffer.ts`, the `"bootcamp-offer"` boot interrupt in `BootInterrupts.ts`.
  - It shows when games played is 0, Boot Camp isn't done and it hasn't been offered before (`fl_bootcamp_offered`).
  - It ranks after `grant-welcome`. At most 2 interrupts per boot (`MAX_BOOT_INTERRUPTS`); only the offer ever takes the second slot.
  - It shows on portals too, and also for a boot with no `/users/@me` profile.
  - It is loaded on demand (`LazyModals.ts`), so the homepage chunk doesn't carry it.
- **Help:** a permanent Boot Camp button. It reads "Replay Boot Camp" once done.
- **URL flags** (`Main.handleUrl`):
  - `?bootcamp` starts Boot Camp. Replay and Regroup use it.
  - `?quick_skirmish` starts the Quick Skirmish. "Play a quick match" uses it, and so does a portal Skip.
  - Both exist because Main ignores `start-tutorial` / `start-quick-skirmish` while a game is running.
- **Skip** (button or Esc): always visible, one tap, sets `fl_bootcamp_offered`, restores 1x speed. On the web it goes to the menu; on a game portal it goes into the Quick Skirmish.
- **`gameplayStart()`:** called once on every game start by `Main`'s join path, Boot Camp included, so Deploy needs no second call.

## Quick Skirmish and Field Guide tips

`SinglePlayerModal.startQuickSkirmish()` starts:

- Italia, the smallest listed map, at Compact size
- Easy difficulty
- 8 tribes and 2 nations
- 30 s spawn immunity (`spawnImmunityDuration`)

The game is marked in `FieldGuideMode.ts`, so its Field Guide (`TutorialPanel.ts`) runs in **tips mode**, not the 22 steps. Tips mode shows at most 3 first-time one-liners per match (`hud/FieldGuideTips.ts`):

- a bordering enemy's defense post
- troops running low (after first being above 30%)
- reaching the coast

## Flags

| Key                   | Meaning                                                                         |
| --------------------- | ------------------------------------------------------------------------------- |
| `fl_bootcamp_done`    | The end card was reached. It hides the home chip and switches Help to "Replay". |
| `fl_bootcamp_offered` | The offer was answered, or Boot Camp was skipped. The offer never shows again.  |

Both are plain `localStorage` keys on the device (`BootCampFlags.ts`, mirrored on `UserSettings`). Every read and write is wrapped in try/catch, so blocked storage never breaks the page.

## Analytics (phase 1)

Events go to `gtag` when present, and to `console.debug`. They carry no personal data.

- `bootcamp_offer_shown`, `bootcamp_offer_accept`, `bootcamp_offer_dismiss`
- `bootcamp_start`
- `bootcamp_step_done {step, ms, rejects}`
- `bootcamp_skip {step}`
- `bootcamp_restart {step}`
- `bootcamp_won {ms}`
- `bootcamp_next {choice}`

## Files

**Pure rules** (unit-tested in `edge/test/node/`):

- `src/client/hud/BootCamp.ts`: the step machine (`stepFor`, `judge`, `pacer`, `pickSafeTarget`).
- `src/client/hud/FieldGuideTips.ts`: the tips cursor.

**In-game:**

- `src/client/hud/layers/bootcamp/`:
  - `BootCampOverlay.ts`
  - `BootCampCard.ts`
  - `BootCampSpotlight.ts`
  - `BootCampEnd.ts`
  - `RookIcon.ts`
- `src/client/hud/BootCampEvents.ts`.

**Homepage:**

- `src/client/BootCampOffer.ts`
- `src/client/BootCampFlags.ts`
- `src/client/FieldGuideMode.ts`
- `src/client/PortalTutorial.ts`

**Tests:**

- `bootCamp.test.ts`
- `bootCampText.test.ts`
- `bootCampEntry.test.ts`
- `fieldGuideTips.test.ts`

Run them with:

```
cd edge && npx vitest run test/node/bootCamp.test.ts test/node/bootCampText.test.ts test/node/bootCampEntry.test.ts test/node/fieldGuideTips.test.ts --project edge-node
```

**Engine:** unchanged. The scenario is still the existing `tutorial: true` config: passive nations, small nukes, collapse under 250 tiles, and the human-alone win in `TutorialSilo.ts`, `TutorialCollapse.ts` and `WinCheck`. The manifest rename only changes display names.

## Licence and credit

Frontliner is a fork of OpenFront and is licensed under the AGPL-3.0 (see `LICENSE` and `LICENSING.md`). The Proving Ground terrain is OpenFront's Tutorial map; keep `author: "evanpelle"` in `Maps.gen.ts`. The end card carries the credit line `ftut.credit`: "Built on OpenFront (AGPL-3.0)".

Boot Camp's text, the Rook icon, the hand pointer, the colours and the end card are our own. Nothing is taken from other games' bundles. Pause-until-act, the spotlight and the result chips are general patterns.
