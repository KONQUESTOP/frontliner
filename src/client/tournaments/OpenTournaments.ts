// Small on purpose: the nav bars import this, so the homepage chunk only gets
// these few lines; the Tournaments page itself loads on the first click.

/**
 * Opens the Tournaments page, or a tournament's info page when given its id
 * (and one of its matches, for a shared `#tournament=<id>&match=<id>` link).
 */
export function openTournamentsLazy(id?: string, match?: string | null): void {
  void import("./TournamentsPage").then((m) => m.openTournaments(id, match));
}
