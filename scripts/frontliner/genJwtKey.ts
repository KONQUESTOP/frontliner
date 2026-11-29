// Generates the Ed25519 keypair the edge signs access tokens with (§4.1).
//
//   npx tsx scripts/frontliner/genJwtKey.ts [--kid <id>] [--json]
//
// Prints the private JWK (-> `wrangler secret put JWT_PRIVATE_JWK -c edge/wrangler.toml`)
// and the public JWK (-> [vars] JWT_PUBLIC_JWK in edge/wrangler.toml). It writes
// nothing to disk. Rotation: move the current public JWK to
// JWT_PREVIOUS_PUBLIC_JWK, install the new pair, deploy, and drop the previous
// key a day later (access tokens live 15 minutes; Node game servers cache
// keys[0] until restart).

import { exportJWK, generateKeyPair } from "jose";
import { randomBytes } from "node:crypto";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const kid =
  arg("--kid") ??
  `fl-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString("hex")}`;
if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid)) {
  console.error("--kid must be 1-64 chars of [A-Za-z0-9._-]");
  process.exit(1);
}

const { publicKey, privateKey } = await generateKeyPair("EdDSA", {
  crv: "Ed25519",
  extractable: true,
});
const meta = { kid, alg: "EdDSA", use: "sig" };
const pub = { ...(await exportJWK(publicKey)), ...meta };
const priv = { ...(await exportJWK(privateKey)), ...meta };

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ kid, publicJwk: pub, privateJwk: priv }));
} else {
  console.log(`# kid: ${kid}`);
  console.log("");
  console.log(
    "# SECRET. Paste into: npx wrangler secret put JWT_PRIVATE_JWK -c edge/wrangler.toml",
  );
  console.log(JSON.stringify(priv));
  console.log("");
  console.log("# Public. edge/wrangler.toml [vars]:");
  console.log(`JWT_PUBLIC_JWK = '${JSON.stringify(pub)}'`);
}
