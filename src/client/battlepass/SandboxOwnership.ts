import type { ExtraKind } from "@openfront/shared/FrontlinerCosmetics";

// What the dev battle-pass sandbox (TestState.ts) owns, readable from code
// that must not load the sandbox itself (Cosmetics.ts is on the homepage
// chunk). TestState registers itself when it loads; until then, nothing is
// owned. The sandbox is in memory, so a reload starts with nothing again:
// a skin only counts once a crate, claim or host grant gave it this session.
//
// Kept on a global (Symbol.for) so a second copy of this module (Vite hot
// reload) reads the same registration.

export interface SandboxOwnership {
  skin(id: string): boolean;
  extra(kind: ExtraKind, id: string): boolean;
}

const KEY = Symbol.for("frontliner.sandboxOwnership");

type Holder = { [KEY]?: SandboxOwnership };

export function registerSandboxOwnership(ownership: SandboxOwnership): void {
  (globalThis as Holder)[KEY] = ownership;
}

/** True when the sandbox owns this skin; false when it isn't loaded. */
export function sandboxOwnsSkin(id: string): boolean {
  return (globalThis as Holder)[KEY]?.skin(id) ?? false;
}

/** True when the sandbox's progress unlocks this flag, crown or effect. */
export function sandboxOwnsExtra(kind: ExtraKind, id: string): boolean {
  return (globalThis as Holder)[KEY]?.extra(kind, id) ?? false;
}
