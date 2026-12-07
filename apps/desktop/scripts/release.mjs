#!/usr/bin/env node
// Builds the desktop app for this OS and publishes it to the electron-updater feed.
//
//   npm run release                         # build, then copy to release/feed (local test feed)
//   npm run release -- --to local --dir D   # same, into folder D
//   npm run release -- --to r2              # build, then upload to Cloudflare R2
//
// Options:
//   --to local|r2     Where to publish (default: local).
//   --dir <path>      Local feed folder (default: apps/desktop/release/feed).
//   --rollout <1-99>  Staged rollout: only this percentage of users get the update.
//   --skip-build      Publish what is already in apps/desktop/release.
//   --dry-run         Show what would be published without copying or uploading.
//   --force           Publish even if the feed already has this version or a newer one.
//
// R2 needs these variables, from the environment or apps/desktop/.env.release (see
// .env.release.example): R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
// R2_PUBLIC_URL (the bucket's public URL) is baked into the app as its update feed; without it the
// build uses publish.url from electron-builder.yml.
//
// Bump "version" in apps/desktop/package.json before each release. Run this on each OS you ship
// (macOS, Windows, Linux). Every OS has its own manifest, so the runs don't overwrite each other.

import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import YAML from "yaml";

const desktopDir = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");
const releaseDir = path.join(desktopDir, "release");

const { values: opts } = parseArgs({
  options: {
    to: { type: "string", default: "local" },
    dir: { type: "string", default: path.join(releaseDir, "feed") },
    rollout: { type: "string" },
    "skip-build": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    force: { type: "boolean", default: false },
  },
});

if (opts.to !== "local" && opts.to !== "r2") fail(`--to must be "local" or "r2", not "${opts.to}"`);
const rollout = opts.rollout === undefined ? undefined : Number(opts.rollout);
if (rollout !== undefined && !(Number.isInteger(rollout) && rollout >= 1 && rollout <= 99)) {
  fail("--rollout must be a whole number from 1 to 99");
}

const { version } = JSON.parse(await readFile(path.join(desktopDir, "package.json"), "utf8"));
const target = opts.to === "r2" ? r2Target() : localTarget(path.resolve(opts.dir));
const feedUrl = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
if (opts.to === "r2" && !feedUrl) fail("R2_PUBLIC_URL is not set (see .env.release.example)");

log(`Mosim ${version} → ${target.name}`);

if (!opts["skip-build"]) {
  run("npm", ["run", "build"], repoRoot);
  const feedArgs = feedUrl ? [`-c.publish.url=${feedUrl}`] : [];
  if (feedUrl) log(`update feed: ${feedUrl}`);
  run("npx", ["electron-builder", "--publish", "never", ...feedArgs], desktopDir);
}

// Manifests (latest.yml, latest-mac.yml, latest-linux.yml, ...) for this version, and every
// artifact of this version (installers, update zips, blockmaps).
const entries = await readdir(releaseDir);
const manifests = [];
for (const name of entries.filter((n) => /^latest.*\.yml$/.test(n))) {
  const doc = YAML.parse(await readFile(path.join(releaseDir, name), "utf8"));
  if (doc?.version === version) manifests.push({ name, doc });
}
if (manifests.length === 0) {
  fail(`no latest*.yml for ${version} in ${releaseDir}. Did the build run?`);
}
const artifacts = [];
for (const name of entries.filter((n) => n.includes(`-${version}-`))) {
  if ((await stat(path.join(releaseDir, name))).isFile()) artifacts.push(name);
}
for (const { name, doc } of manifests) {
  for (const file of doc.files ?? []) {
    if (!artifacts.includes(file.url)) fail(`${name} lists ${file.url}, which is not in release/`);
  }
}

// Refuse to replace a newer or equal published version (that would be a no-op or a downgrade).
for (const { name } of manifests) {
  const published = await target.readText(name);
  const current = published ? YAML.parse(published)?.version : undefined;
  if (current && compareVersions(current, version) >= 0 && !opts.force) {
    fail(`${target.name} already serves ${current} in ${name}. Bump the version or pass --force.`);
  }
  log(`${name}: ${current ?? "(none)"} → ${version}`);
}

if (rollout !== undefined) {
  for (const m of manifests) m.doc.stagingPercentage = rollout;
  log(`staged rollout: ${rollout}% of users`);
}

// Artifacts first, manifests last: clients only see the new version once every file it points to
// is in place.
for (const name of artifacts) {
  log(`  ${name}`);
  if (!opts["dry-run"]) await target.putFile(name, path.join(releaseDir, name));
}
for (const { name, doc } of manifests) {
  log(`  ${name}`);
  if (!opts["dry-run"]) await target.putText(name, YAML.stringify(doc));
}

log(opts["dry-run"] ? "dry run: nothing was published" : `published ${version} to ${target.name}`);
if (opts.to === "local" && !opts["dry-run"]) {
  log(`test it: npx serve ${target.dir} -l 8080, then run an older installed build with`);
  log("  MOSIM_UPDATE_URL=http://127.0.0.1:8080");
}

function localTarget(dir) {
  return {
    name: dir,
    dir,
    async readText(name) {
      return readFile(path.join(dir, name), "utf8").catch(() => undefined);
    },
    async putFile(name, src) {
      await mkdir(dir, { recursive: true });
      await copyFile(src, path.join(dir, name));
    },
    async putText(name, text) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, name), text);
    },
  };
}

function r2Target() {
  const env = (key) => process.env[key] || fail(`${key} is not set (see .env.release.example)`);
  const bucket = env("R2_BUCKET");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env("R2_ACCESS_KEY_ID"),
      secretAccessKey: env("R2_SECRET_ACCESS_KEY"),
    },
  });
  return {
    name: `r2://${bucket}`,
    async readText(name) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: name }));
        return await res.Body?.transformToString();
      } catch (err) {
        if (err?.name === "NoSuchKey") return undefined;
        throw err;
      }
    },
    async putFile(name, src) {
      const { size } = await stat(src);
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: name,
          Body: createReadStream(src),
          ContentLength: size,
          ContentType: "application/octet-stream",
          // Artifact names include the version, so they never change once uploaded.
          CacheControl: "public, max-age=31536000, immutable",
        }),
      );
    },
    async putText(name, text) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: name,
          Body: text,
          ContentType: "text/yaml; charset=utf-8",
          // Manifests change on every release, so clients must always revalidate them.
          CacheControl: "no-cache",
        }),
      );
    },
  };
}

/** Compares semver strings: numeric x.y.z, then a release sorts after its prereleases. */
function compareVersions(a, b) {
  const [aCore, aPre] = a.split("-", 2);
  const [bCore, bPre] = b.split("-", 2);
  const an = aCore.split(".").map(Number);
  const bn = bCore.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((an[i] ?? 0) !== (bn[i] ?? 0)) return (an[i] ?? 0) - (bn[i] ?? 0);
  }
  if (aPre === bPre) return 0;
  if (aPre === undefined) return 1;
  if (bPre === undefined) return -1;
  return aPre.localeCompare(bPre, undefined, { numeric: true });
}

function run(cmd, args, cwd) {
  log(`$ ${cmd} ${args.join(" ")}`);
  const { status } = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (status !== 0) fail(`${cmd} ${args.join(" ")} exited with ${status}`);
}

function log(message) {
  console.log(`[release] ${message}`);
}

function fail(message) {
  console.error(`[release] error: ${message}`);
  process.exit(1);
}
