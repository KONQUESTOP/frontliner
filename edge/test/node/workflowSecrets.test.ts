// The deploy and backup workflows give the Cloudflare API token only to the
// steps that run wrangler (or only check that it is set), never at job level,
// so dependency code run by `npm run inst`, the build or the tests can't read
// it from process.env.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "../../../.github/workflows");
const CF = /CLOUDFLARE_(API_TOKEN|ACCOUNT_ID):\s*\$\{\{\s*secrets\./;

interface Step {
  name: string;
  env: string;
  run: string;
}

/** Job-level env text and each step's name/env/run (2-space workflow YAML). */
function parse(yaml: string): { jobEnv: string; steps: Step[] } {
  const lines = yaml.split("\n");
  let jobEnv = "";
  const steps: Step[] = [];
  let section: "jobEnv" | "env" | "run" | "" = "";
  for (const line of lines) {
    if (/^ {4}env:/.test(line)) {
      section = "jobEnv";
      continue;
    }
    if (/^ {6}- /.test(line)) {
      steps.push({ name: "", env: "", run: "" });
      section = "";
    }
    const step = steps.at(-1);
    const name = line.match(/^ {6}[- ] name: (.*)$/);
    if (step && name) step.name = name[1];
    if (step && /^ {8}env:/.test(line)) {
      section = "env";
      continue;
    }
    if (step && /^ {8}run:/.test(line)) {
      section = "run";
      step.run += line + "\n";
      continue;
    }
    if (/^ {0,4}\S/.test(line)) section = "";
    if (section === "jobEnv") jobEnv += line + "\n";
    else if (step && section === "env" && /^ {10}/.test(line))
      step.env += line + "\n";
    else if (step && section === "run") step.run += line + "\n";
    else if (/^ {8}\S/.test(line)) section = "";
  }
  return { jobEnv, steps };
}

describe.each(["deploy.yml", "backup.yml"])(
  "%s Cloudflare token scope",
  (file) => {
    const { jobEnv, steps } = parse(readFileSync(join(dir, file), "utf8"));

    it("keeps the token out of job-level env", () => {
      expect(jobEnv).not.toMatch(/CLOUDFLARE_/);
      expect(steps.length).toBeGreaterThan(2);
    });

    it("gives it only to wrangler steps or the config check", () => {
      const withToken = steps.filter((s) => CF.test(s.env));
      expect(withToken.length).toBeGreaterThan(0);
      for (const s of withToken) {
        if (s.name === "Check configuration") {
          expect(s.run, s.name).not.toMatch(/\b(npm|npx|node|tsx|vitest)\b/);
          continue;
        }
        expect(s.run, s.name).toMatch(/npx wrangler (deploy|d1)/);
        expect(s.run, s.name).not.toMatch(/--dry-run|npm run|vitest|tsx/);
      }
    });

    it("never gives it to the install, build or test steps", () => {
      for (const s of steps) {
        if (
          /npm run (inst|edge:test|edge:typecheck)|prepareAssets|--dry-run/.test(
            s.run,
          )
        ) {
          expect(s.env, s.name).not.toMatch(/CLOUDFLARE_/);
        }
      }
    });
  },
);
