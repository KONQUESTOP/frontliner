// When the store page refetches its daily rotation after it ended (Store.ts).
// Pure, so edge/test/node/storeRollover.test.ts can drive it with a fake clock.

import type { StoreRotationResponse } from "@openfront/shared/FrontlinerApiSchemas";

/** The first wait before refetching an ended rotation again, and the cap. */
export const ROLLOVER_RETRY_MIN_MS = 15_000;
export const ROLLOVER_RETRY_MAX_MS = 120_000;

/**
 * One refetch at a time once the rotation has ended. A refetch that still
 * answers an ended rotation (the client clock is ahead of the server's, an
 * edge cache served the old day) or fails waits ROLLOVER_RETRY_MIN_MS before
 * the next try, doubling up to ROLLOVER_RETRY_MAX_MS; a current answer
 * resets the wait.
 */
export class RolloverGate {
  private inFlight = false;
  private retryAt = 0;
  private delay = ROLLOVER_RETRY_MIN_MS;

  /** Whether the ticker should refetch now. */
  due(rotationEndsAt: number | null, now: number): boolean {
    return (
      rotationEndsAt !== null &&
      now >= rotationEndsAt &&
      !this.inFlight &&
      now >= this.retryAt
    );
  }

  /** A fetch started (from the ticker or anywhere else). */
  started(): void {
    this.inFlight = true;
  }

  /**
   * A fetch finished. `endsAt` is the answered rotation's end, or null when
   * the fetch failed.
   */
  finished(endsAt: number | null, now: number): void {
    this.inFlight = false;
    if (endsAt !== null && endsAt > now) {
      this.delay = ROLLOVER_RETRY_MIN_MS;
      this.retryAt = 0;
      return;
    }
    this.retryAt = now + this.delay;
    this.delay = Math.min(this.delay * 2, ROLLOVER_RETRY_MAX_MS);
  }
}

/** Same day and the same offers at the same prices. */
export function sameOffers(
  a: StoreRotationResponse | null,
  b: StoreRotationResponse,
): boolean {
  if (a === null || a.day !== b.day || a.offers.length !== b.offers.length)
    return false;
  return a.offers.every((o, i) => {
    const p = b.offers[i];
    return (
      o.skinId === p.skinId && o.plutonium === p.plutonium && o.caps === p.caps
    );
  });
}
