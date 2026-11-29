// The dev server (vite.config.ts server.fs.deny) never serves anything under
// edge/: not only .dev.vars and the local D1 files, but any future secret
// file with another name. A bare "edge/**" pattern never matched, because
// Vite matches deny globs against absolute paths.

import { join } from "node:path";
import { isFileLoadingAllowed, resolveConfig, type ResolvedConfig } from "vite";
import { beforeAll, describe, expect, it } from "vitest";

const repo = join(__dirname, "../../..");
const abs = (p: string) => join(repo, p).split("\\").join("/");

let config: ResolvedConfig;

beforeAll(async () => {
  process.env.SKIP_BROWSER_OPEN = "true";
  config = await resolveConfig(
    {
      configFile: join(repo, "vite.config.ts"),
      root: repo,
      logLevel: "silent",
    },
    "serve",
    "development",
  );
}, 60_000);

describe("vite dev server fs.deny", () => {
  it.each([
    "edge/.dev.vars",
    "edge/wrangler.toml",
    "edge/src/core/contracts.ts",
    "edge/secrets.json",
    "edge/prod.vars",
    "edge/.wrangler/state/v3/d1/db.sqlite",
  ])("denies %s", (p) => {
    expect(isFileLoadingAllowed(config, abs(p))).toBe(false);
  });

  it.each([
    "src/client/Main.ts",
    "packages/shared/src/AssetUrls.ts",
    "index.html",
  ])("still serves %s", (p) => {
    expect(isFileLoadingAllowed(config, abs(p))).toBe(true);
  });
});
