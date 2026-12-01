// What the front-page locker (PartyLocker.ts) is previewing on your own land
// right now: the item under the pointer (or under a held finger), shown on
// your piece until the pointer leaves, then what you wear comes back. Local
// only: nothing here is saved or sent to the party. Homepage-safe (no
// imports).

export type PreviewKind = "skin" | "land" | "crown" | "flag";

export interface LockerPreview {
  kind: PreviewKind;
  /** The item's id; null previews the tab's "None" / default choice. */
  id: string | null;
}

/** `document` event after the preview changed (detail: the preview or null). */
export const LOCKER_PREVIEW_EVENT = "locker-preview";

let current: LockerPreview | null = null;

/** The current preview, if any. */
export function lockerPreview(): LockerPreview | null {
  return current;
}

/** Starts (or with null ends) a preview, and announces it when it changed. */
export function setLockerPreview(next: LockerPreview | null): void {
  if (
    next === current ||
    (next !== null &&
      current !== null &&
      next.kind === current.kind &&
      next.id === current.id)
  ) {
    return;
  }
  current = next;
  if (typeof document !== "undefined") {
    document.dispatchEvent(
      new CustomEvent<LockerPreview | null>(LOCKER_PREVIEW_EVENT, {
        detail: next,
      }),
    );
  }
}

/**
 * What to show for `kind` on your piece: the previewed item when the
 * preview is of that kind, else `worn` (what you have equipped).
 */
export function previewOr<T extends string | null>(
  kind: PreviewKind,
  worn: T,
): string | null {
  return current !== null && current.kind === kind ? current.id : worn;
}

/** Whether a preview of `kind` is showing. */
export function previewing(kind?: PreviewKind): boolean {
  return current !== null && (kind === undefined || current.kind === kind);
}
