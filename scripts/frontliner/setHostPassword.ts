// Sets the tournament host-panel password on the live Worker: asks for it
// twice with hidden input, derives the PBKDF2 string the edge checks
// (edge/src/auth/hostPassword.ts) and pipes it on stdin to
//
//   npx wrangler secret put HOST_PANEL_PASSWORD_HASH -c edge/wrangler.toml
//
// The password and the hash are never printed, logged or written to disk.
// Setting a new password ends every open host session.
//
//   npx tsx scripts/frontliner/setHostPassword.ts

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  hashHostPassword,
  HOST_PASSWORD_ITERATIONS,
  HOST_PASSWORD_MIN_LENGTH,
  parseHostPasswordHash,
  verifyHostPassword,
} from "../../edge/src/auth/hostPassword";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** Reads one line from the TTY without echoing it. */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const done = (err: Error | null) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stdout.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        const code = ch.charCodeAt(0);
        if (ch === "\r" || ch === "\n") return done(null);
        if (code === 3) return done(new Error("cancelled")); // Ctrl-C
        if (code === 4) return done(new Error("cancelled")); // Ctrl-D
        if (code === 127 || code === 8) {
          value = Array.from(value).slice(0, -1).join("");
        } else if (code === 21) {
          value = ""; // Ctrl-U
        } else if (code >= 32) {
          value += ch;
        }
      }
    };
    stdin.on("data", onData);
  });
}

function putSecret(hash: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npx",
      [
        "wrangler",
        "secret",
        "put",
        "HOST_PANEL_PASSWORD_HASH",
        "-c",
        "edge/wrangler.toml",
      ],
      { cwd: ROOT, stdio: ["pipe", "inherit", "inherit"] },
    );
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
    child.stdin.end(hash);
  });
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(
      "setHostPassword: run this in an interactive terminal (the password is typed, never piped).",
    );
    process.exit(2);
  }
  console.log(
    `Host-panel password (at least ${HOST_PASSWORD_MIN_LENGTH} characters). Nothing is shown while you type.`,
  );
  const first = await readHidden("New host password: ");
  if (Array.from(first).length < HOST_PASSWORD_MIN_LENGTH) {
    console.error(
      `Too short: use at least ${HOST_PASSWORD_MIN_LENGTH} characters. Nothing was changed.`,
    );
    process.exit(1);
  }
  if (first.trim() !== first) {
    console.error(
      "The password starts or ends with a space. Nothing was changed.",
    );
    process.exit(1);
  }
  const second = await readHidden("Type it again: ");
  if (second !== first) {
    console.error("The two passwords differ. Nothing was changed.");
    process.exit(1);
  }

  const hash = await hashHostPassword(first, HOST_PASSWORD_ITERATIONS);
  // Self-check before upload: the edge must accept what we send.
  const parsed = parseHostPasswordHash(hash);
  if (!parsed || !(await verifyHostPassword(parsed, first))) {
    console.error("Internal error: the derived hash does not verify.");
    process.exit(1);
  }

  console.log(
    "Uploading HOST_PANEL_PASSWORD_HASH with wrangler (open host sessions end)...",
  );
  const code = await putSecret(hash);
  if (code !== 0) {
    console.error(`wrangler secret put failed (exit ${code}).`);
    process.exit(code);
  }
  console.log("Done. Unlock the host panel on the Tournaments page.");
}

main().catch((e: unknown) => {
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  console.error(
    (e as Error).message === "cancelled"
      ? "Cancelled. Nothing was changed."
      : `setHostPassword failed: ${(e as Error).message}`,
  );
  process.exit(1);
});
