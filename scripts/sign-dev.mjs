// Signs the dev core (target/debug/mosim) with a stable identity on macOS, so the keychain
// keeps trusting it across rebuilds. The keychain lets only the app that saved a key read it
// without asking, and it knows an ad-hoc signed binary (cargo's default) by its exact contents:
// every rebuild is a new app and asks again, and a denied or unanswered prompt reads as "no key".
// Signed with a certificate, the app is "this identifier from this certificate", which a rebuild
// still is, so "Always Allow" lasts.
//
//   node scripts/sign-dev.mjs [binary]   (default target/debug/mosim; a no-op off macOS)
//
// The identity is MOSIM_SIGN_IDENTITY when set, else an "Apple Development" certificate, else the
// self-signed "Mosim Dev" one `mosim setup` makes. Never fails the caller: without an identity it
// says so and leaves the binary as it is.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDENTIFIER = "dev.mosim.core";
const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** What `codesign -dvv` says about `binary` (it prints to stderr). */
function signature(binary) {
  return spawnSync("codesign", ["-dvv", binary], { encoding: "utf8" }).stderr ?? "";
}

function identity() {
  if (process.env.MOSIM_SIGN_IDENTITY) return process.env.MOSIM_SIGN_IDENTITY;
  // Without -v: "Mosim Dev" is self-signed, so macOS lists it as not trusted, which codesign and
  // the keychain's match don't need. An Apple certificate must be valid (not expired or revoked).
  const lines = run("security", ["find-identity", "-p", "codesigning"]).split("\n");
  const usable = (l, name) =>
    l.includes(`"${name}`) && (name === "Mosim Dev" || !l.includes("CSSMERR"));
  for (const name of ["Apple Development:", "Mosim Dev"]) {
    // `  1) <SHA-1> "Apple Development: …"`: the hash, since several can share a name.
    const hash = lines.find((l) => usable(l, name))?.match(/\b([0-9A-F]{40})\b/)?.[1];
    if (hash) return hash;
  }
  return null;
}

/** Signs `binary` unless it already is; returns what happened, for the caller to print. */
export function signDev(binary = path.join(repo, "target/debug/mosim")) {
  if (process.platform !== "darwin" || !fs.existsSync(binary)) return "skipped";
  const current = signature(binary);
  if (current.includes(`Identifier=${IDENTIFIER}\n`) && current.includes("Authority=")) {
    return "signed";
  }
  try {
    const id = identity();
    if (!id) {
      console.error(
        "[sign-dev] no signing identity, so macOS asks for keychain access after every rebuild: run mosim setup",
      );
      return "unsigned";
    }
    run("codesign", ["--force", "--sign", id, "--identifier", IDENTIFIER, binary]);
    return "signed now";
  } catch (error) {
    console.error(`[sign-dev] could not sign ${binary}: ${String(error.stderr ?? error.message)}`);
    return "unsigned";
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  signDev(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
}
