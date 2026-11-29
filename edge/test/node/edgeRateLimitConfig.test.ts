// Audit 1 #12: production keeps a per-IP Workers Rate Limiting binding on the
// Worker (src/index.ts checks it before routing), and while the site stays on
// workers.dev the accepted risk is written next to workers_dev.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const toml = readFileSync(join(__dirname, "../../wrangler.toml"), "utf8");

describe("wrangler.toml edge rate limit", () => {
  it("declares EDGE_RATE_LIMIT with a per-IP limit", () => {
    const m = toml.match(
      /\[\[ratelimits\]\]\s*\nname = "EDGE_RATE_LIMIT"\s*\nnamespace_id = "\d+"\s*\nsimple = \{ limit = (\d+), period = (10|60) \}/,
    );
    expect(m).not.toBeNull();
    // Low enough that one IP cannot spend the 100k/day quota's D1/DO work.
    expect(Number(m![1]) / Number(m![2])).toBeLessThanOrEqual(10);
  });

  it("documents the accepted risk while workers_dev is on", () => {
    if (/^workers_dev = true/m.test(toml)) {
      expect(toml).toMatch(/ACCEPTED RISK \(security audit 1 #12\)/);
    }
  });
});
