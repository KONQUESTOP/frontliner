import {
  RENDERABLE_NAME_CHAR_RE,
  RENDERABLE_NAME_HAS_ALNUM_RE,
} from "@openfront/engine-api/Schemas";
import { resolveTribeNameData } from "@openfront/engine-lib/execution/utils/TribeNames";
import { ANON_WORDS, anonWordName } from "@openfront/shared/AnonNames";
import {
  ACCOUNT_NAME_CHAR_RE,
  MAX_ACCOUNT_USERNAME_LENGTH,
  MAX_USERNAME_LENGTH,
  MIN_ACCOUNT_USERNAME_LENGTH,
  MIN_USERNAME_LENGTH,
  validateAccountUsername,
} from "./validations/username";

// What name a player plays under, resolved in one place.
//
// This used to live inside <username-input>, which meant the join path had to
// reach back into the DOM to ask (`document.querySelector("username-input")`).
// Everything here is pure:
// callers pass values in, so the whole precedence is unit-testable without a
// component, and every caller gets the same answer.

/** Which branch of the precedence produced the name. */
export type PlayerNameSource = "stored" | "persona" | "generated";

export interface PlayerNameInputs {
  /**
   * The free-form name the player typed or has stored. Reported as-is (trimmed
   * and clamped) even when it fails validation — it is the player's own text,
   * so the caller shows an error rather than resolution silently swapping in
   * another name.
   */
  storedName: string | null;
  /** The raw platform persona (Steam), before sanitising. */
  persona: string | null;
  /** The generated Anon… name to fall back to. Minted once per session. */
  generatedName: string;
}

export interface ResolvedPlayerName {
  name: string;
  source: PlayerNameSource;
}

// Trim rather than reject: a name stored before the cap would otherwise fail
// validation and block play.
export function clampUsername(name: string): string {
  return name.length > MAX_USERNAME_LENGTH
    ? name.slice(0, MAX_USERNAME_LENGTH).trim()
    : name;
}

// Cut to the free-form cap, not the wire cap: the result becomes the name in
// the field, so anything longer would be seeded and then rejected by the very
// form the player is looking at.
//
// Prefer a word boundary — "Ada Lovelace the Countess" reads as "Ada Lovelace
// the", not "Ada Lovelace the Cou" — but only when enough survives; a single
// long word is cut where it falls.
function truncateToCap(name: string): string {
  if (name.length <= MAX_USERNAME_LENGTH) return name;
  const hard = name.slice(0, MAX_USERNAME_LENGTH).trim();
  // Already a clean cut — don't go looking for an earlier boundary and throw
  // away a whole word that fitted. Two ways that happens: the character after
  // the cut is a space, or `trim()` just removed one from the end of the slice
  // (which is the only thing it can remove, since `collapsed` arrives with no
  // leading, trailing or repeated whitespace).
  if (hard.length < MAX_USERNAME_LENGTH) return hard;
  if (name[MAX_USERNAME_LENGTH] === " ") return hard;
  const lastSpace = hard.lastIndexOf(" ");
  // No boundary worth cutting back to — a single long word is cut where it
  // falls rather than reduced to a stub.
  if (lastSpace < MIN_USERNAME_LENGTH) return hard;
  return hard.slice(0, lastSpace);
}

// A platform persona reduced to something playable, or null when nothing
// usable survives.
//
// Strip and keep, never reject wholesale. The old rule ran the persona through
// validateUsername() and threw the whole thing away if anything failed, so a
// single emoji, hyphen or accented letter — the decoration most Steam personas
// carry — dropped the player to a generated Anon… name. That is the whole
// "Steam buyers appear as random guests" complaint.
//
// Unrenderable codepoints become a space rather than vanishing, so the words
// either side of a decorative separator stay separate words: "Ada🔥Lovelace"
// is "Ada Lovelace", not "AdaLovelace". Brackets fall out here too — they are
// simply not in the allowlist — so no special case is needed for them.
export function sanitizePersona(
  persona: string | null | undefined,
): string | null {
  if (!persona) return null;
  const kept = Array.from(persona, (ch) =>
    RENDERABLE_NAME_CHAR_RE.test(ch) ? ch : " ",
  ).join("");
  const collapsed = kept.replace(/\s+/g, " ").trim();
  const name = truncateToCap(collapsed);
  if (name.length < MIN_USERNAME_LENGTH) return null;
  // Punctuation alone is not a name. Without this a persona of "★★★★" or
  // "..." would seed "..." — worse for the player than an Anon… name, which
  // at least reads as a placeholder.
  if (!RENDERABLE_NAME_HAS_ALNUM_RE.test(name)) return null;
  return name;
}

// The same persona reduced to something the ACCOUNT username form will accept,
// or null when nothing usable survives.
//
// Not the same rule as sanitizePersona, and the difference is load-bearing.
// The in-game name may be anything the renderer can draw — accents, dots — but
// an account username is ASCII word characters with single interior spaces
// (AccountUsernameSchema), because the dot separates a base from its
// discriminator and two bases must never render alike. So "Zoë" and
// "Ada.Lovelace" are perfectly good in-game names and are not account names;
// prefilling the claim form with either would seed a draft that the very form
// showing it rejects on save.
//
// Accents are FOLDED, not dropped. "Müller" is a Latin name written in a
// charset this form does not take, and spacing the diacritic out gives
// "M ller" — a mangling of the player's own name, offered back to them as a
// suggestion. NFKD splits each accented letter into its base plus a combining
// mark and the marks are stripped, so "Müller" gives "Muller" and "Zoë" gives
// "Zoe". A stroked or ligature letter has no decomposition to strip — NFKD
// leaves "Ł", "Ø", "æ" and "ß" exactly as they were — so those are folded
// from the table below instead, which is why "Łukasz" gives "Lukasz" rather
// than "ukasz".
//
// The table runs AFTER the decomposition, not before, so it also catches
// letters that only become foldable once NFKD has been applied: "Ǽ" arrives
// there as "Æ" and leaves as "AE".
//
// What remains disallowed after that becomes a space, same as sanitizePersona
// and for the same reason: throwing a decorated persona away wholesale is what
// sent Steam buyers to Anon… names in the first place, and a decorative
// separator divides words rather than joining them ("Ada.Lovelace" and
// "Ada🔥Lovelace" both give "Ada Lovelace").
//
// Returns only names that validateAccountUsername accepts, so a caller may
// place the result straight into the field. Anything else is null — an empty
// field the player fills in themselves beats a prefilled error.
// Latin letters NFKD cannot decompose, because the mark is part of the glyph
// rather than a combining character: strokes, bars and ligatures. Confined to
// Latin-1 Supplement and Latin Extended-A, which is what the in-game name
// atlas covers (see OPE-221) and therefore the whole range a persona can
// reach this function in.
const FOLD_UNDECOMPOSABLE: Record<string, string> = {
  Ł: "L",
  ł: "l",
  Ø: "O",
  ø: "o",
  Æ: "AE",
  æ: "ae",
  Œ: "OE",
  œ: "oe",
  Ð: "D",
  ð: "d",
  Þ: "TH",
  þ: "th",
  ß: "ss",
  Đ: "D",
  đ: "d",
  Ħ: "H",
  ħ: "h",
  Ŋ: "N",
  ŋ: "n",
  Ŧ: "T",
  ŧ: "t",
  // Dotless i and kra: letters in their own right, not an "i"/"k" with
  // something added, so NFKD has nothing to take off. Without these a Turkish
  // name loses a letter per syllable — "Yıldırım" spaces out to "Y ld r m".
  ı: "i",
  ĸ: "k",
  // No entry for Ŀ/ŀ (L with middle dot). NFKD DOES decompose those — to
  // "L" plus U+00B7 MIDDLE DOT, which is punctuation rather than a combining
  // mark, so it survives the mark strip and becomes a space like any other
  // separator. The letter is already recovered by the time this table runs, so
  // an entry here could never match.
};

export function sanitizeAccountPersona(
  persona: string | null | undefined,
): string | null {
  if (!persona) return null;
  // Decompose, then drop the combining marks NFKD just separated out. Done
  // before the charset filter so a folded letter is judged on its base form.
  const folded = Array.from(persona.normalize("NFKD").replace(/\p{M}+/gu, ""))
    .map((ch) => FOLD_UNDECOMPOSABLE[ch] ?? ch)
    .join("");
  const kept = Array.from(folded, (ch) =>
    ACCOUNT_NAME_CHAR_RE.test(ch) ? ch : " ",
  ).join("");
  const collapsed = kept.replace(/\s+/g, " ").trim();
  // Cut at the account cap rather than the free-form one. They are equal today
  // and are separate constants precisely because they need not stay equal.
  const name =
    collapsed.length > MAX_ACCOUNT_USERNAME_LENGTH
      ? trimAtBoundary(collapsed, MAX_ACCOUNT_USERNAME_LENGTH)
      : collapsed;
  // Punctuation alone is not a name, exactly as in sanitizePersona: a persona
  // of "-----" passes the account charset and would seed a row of dashes,
  // which is worse for the player than the empty field they would otherwise
  // type into.
  if (!/[a-zA-Z0-9]/.test(name)) return null;
  // The single authority on whether this is usable — length, charset and the
  // no-double-space rule all come back from the form's own validator rather
  // than being re-derived here, so the two cannot drift.
  return validateAccountUsername(name).isValid ? name : null;
}

// Cut to `cap`, preferring a word boundary, exactly as truncateToCap does for
// the free-form name — a truncated name should read as a shorter name, not as
// a word chopped in half. Falls back to a hard cut when no boundary leaves
// enough behind.
function trimAtBoundary(name: string, cap: number): string {
  const hard = name.slice(0, cap).trim();
  if (hard.length < cap) return hard;
  if (name[cap] === " ") return hard;
  const lastSpace = hard.lastIndexOf(" ");
  if (lastSpace < MIN_ACCOUNT_USERNAME_LENGTH) return hard;
  return hard.slice(0, lastSpace);
}

// Whether a stored name has the exact shape genAnonUsername produces:
// "Anon" + a word from the bank + an optional round digit.
//
// Only used to recognise names generated before the usernameIsGenerated flag
// existed, so that an install already poisoned by the one-shot seed can be
// reseeded once. A player who deliberately typed one of these gets reseeded
// from their own Steam persona, which is the same thing they would have got
// had the seed worked in the first place.
export function looksGenerated(name: string): boolean {
  const match = /^Anon([A-Za-z]+)\d?$/u.exec(name);
  return match !== null && ANON_WORDS.includes(match[1]);
}

/**
 * The one ordered rule for what name a player plays under:
 *
 * 1. the free-form name the player typed or stored
 * 2. else the sanitised platform persona
 * 3. else a generated Anon… name
 *
 * Branches 2 and 3 are guaranteed representable on the wire
 * (`UsernameSchema`). Branch 1 is the player's own live text and is validated
 * by the caller instead.
 */
export function resolvePlayerName(
  inputs: PlayerNameInputs,
): ResolvedPlayerName {
  const { storedName, persona, generatedName } = inputs;

  // An empty field is the player having cleared it, not a name — fall through
  // rather than handing the join an empty string.
  const stored = storedName?.trim();
  if (stored) {
    return { name: clampUsername(stored), source: "stored" };
  }

  const sanitized = sanitizePersona(persona);
  if (sanitized !== null) {
    return { name: sanitized, source: "persona" };
  }

  return { name: generatedName, source: "generated" };
}

/**
 * Resolution with nothing to go on — for join paths that can't reach the
 * identity bar at all. Nothing is stored from here, so this is always
 * branch 3.
 */
export function fallbackPlayerName(): ResolvedPlayerName {
  return { name: genAnonUsername(), source: "generated" };
}

// A memorable anonymous username: "Anon" + animal (+ digit). Draws from the same
// word bank as the server-side anonymisation overlay, but keeps the "Anon" prefix
// that the overlay drops — here it tells the player their name is a placeholder.
// Client-side fallback for players who never set a name — no roster here, so it
// draws a random slot (best-effort-unique); the overlay is what guarantees
// uniqueness in-game.
//
// Rejection-sample a uniform slot in [0, bound) from the CSPRNG: drawing a raw
// uint32 and taking `% bound` would be very slightly biased (the top partial
// bucket), so we discard the unrepresentable tail first. The bias is cosmetically
// irrelevant here, but this keeps the draw provably uniform.
export function genAnonUsername(): string {
  const bound = ANON_WORDS.length * 10;
  const limit = Math.floor(0x1_0000_0000 / bound) * bound;
  const buf = new Uint32Array(1);
  let rand: number;
  do {
    crypto.getRandomValues(buf);
    rand = buf[0] ?? 0;
  } while (rand >= limit);
  // The "Anon" prefix lives HERE, not in anonWordName: a signed-out player's
  // handle should say it is a placeholder, whereas the in-game anonymisation
  // setting makes everyone anonymous and gains nothing from repeating the word.
  return `Anon${anonWordName(rand % bound)}`;
}

export type RandomNameStyle = "tribe" | "anon";

// Keep complete tribe names that fit the player-name limit rather than
// truncating a prefix/suffix combination in the middle of a word.
const { prefixes, suffixes } = resolveTribeNameData();
const tribeNames = prefixes.flatMap((prefix) =>
  suffixes
    // The censor removes spaces, so "an Alliance" matches its "anal" pattern.
    .filter((suffix) => !(prefix.endsWith("an") && suffix === "Alliance"))
    .map((suffix) => `${prefix} ${suffix}`)
    .filter((name) => name.length <= MAX_USERNAME_LENGTH),
);

export function generateRandomPlayerName(
  style: RandomNameStyle,
  currentName = "",
): string {
  if (style === "anon") {
    let name: string;
    do {
      name = genAnonUsername();
    } while (name === currentName);
    return name;
  }

  const names = tribeNames.filter((name) => name !== currentName);
  const limit = Math.floor(0x1_0000_0000 / names.length) * names.length;
  const buffer = new Uint32Array(1);
  do {
    crypto.getRandomValues(buffer);
  } while (buffer[0] >= limit);
  return names[buffer[0] % names.length];
}
