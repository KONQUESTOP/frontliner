// Small on purpose: the nav bars import this, so the homepage chunk only gets
// these few lines; the Tournaments page itself loads on the first click.

/** Opens the Tournaments page, or a tournament's info page when given its id. */
export function openTournamentsLazy(id?: string): void {
  void import("./TournamentsPage").then((m) => m.openTournaments(id));
}
