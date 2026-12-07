// Mosim's adapter runner (plan doc 09). Mosim writes this file to .mosim/local/cache/run/ and
// runs it with Bun or Node: `runner.mjs <adapter> <fn>`, the argument object as JSON on stdin.
// The result is the last stdout line, after a marker; the adapter's logs go to stderr.
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";

const MARK = "\u001eMOSIM ";
const write = process.stdout.write.bind(process.stdout);
const toErr = (...parts) =>
  process.stderr.write(`${parts.map((p) => (typeof p === "string" ? p : inspect(p))).join(" ")}\n`);
console.log = toErr;
console.info = toErr;
console.debug = toErr;

const CODE = /\.[cm]?[jt]sx?$|\.json$/;
const EXTS = [".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.js"];

// Node: extensionless relative imports (`./util`) and JSON imports without `with { type }`, as
// in a bundler. Bun does both already.
if (!process.versions.bun) {
  if (typeof nodeModule.registerHooks === "function") {
    nodeModule.registerHooks({
      resolve(spec, ctx, next) {
        try {
          return next(spec, ctx);
        } catch (err) {
          if (!/^\.{0,2}\//.test(spec) || CODE.test(spec)) throw err;
          for (const ext of EXTS) {
            try {
              return next(spec + ext, ctx);
            } catch {}
          }
          throw err;
        }
      },
      load(url, ctx, next) {
        if (url.startsWith("file:") && url.endsWith(".json")) {
          return { format: "json", source: readFileSync(new URL(url), "utf8"), shortCircuit: true };
        }
        return next(url, ctx);
      },
    });
  } else if (typeof nodeModule.register === "function") {
    const hooks = `
      import { readFile } from "node:fs/promises";
      const CODE = ${CODE};
      const EXTS = ${JSON.stringify(EXTS)};
      export async function resolve(spec, ctx, next) {
        try { return await next(spec, ctx); } catch (err) {
          if (!/^\\.{0,2}\\//.test(spec) || CODE.test(spec)) throw err;
          for (const ext of EXTS) { try { return await next(spec + ext, ctx); } catch {} }
          throw err;
        }
      }
      export async function load(url, ctx, next) {
        if (url.startsWith("file:") && url.endsWith(".json")) {
          return { format: "json", source: await readFile(new URL(url), "utf8"), shortCircuit: true };
        }
        return next(url, ctx);
      }`;
    nodeModule.register(`data:text/javascript,${encodeURIComponent(hooks)}`);
  }
}

function finish(result) {
  const json = JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  write(`${MARK}${json ?? "null"}\n`, () => process.exit(0));
}

const [file, name] = process.argv.slice(2);
try {
  const input = readFileSync(0, "utf8");
  const args = input.trim() ? JSON.parse(input) : {};
  const mod = await import(pathToFileURL(file).href);
  let fn = mod;
  let owner = mod;
  for (const part of name.split(".")) {
    owner = fn;
    fn = fn?.[part];
  }
  if (fn === undefined && typeof mod.default === "object" && mod.default) {
    fn = mod.default;
    for (const part of name.split(".")) {
      owner = fn;
      fn = fn?.[part];
    }
  }
  if (typeof fn !== "function") {
    const names = Object.keys(mod).join(", ") || "none";
    finish({ ok: false, error: `${name} is not an exported function (exports: ${names})` });
  } else {
    const value = await fn.call(owner, args);
    finish({ ok: true, value: value === undefined ? null : value });
  }
} catch (err) {
  const e = err instanceof Error ? err : new Error(String(err));
  const denied = e.code === "ERR_ACCESS_DENIED";
  finish({
    ok: false,
    error: denied
      ? `${e.message} (reads and previews cannot write files or start processes; only apply can write, inside the project)`
      : e.message,
    stack: (e.stack ?? "").split("\n").slice(1, 6).join("\n"),
  });
}
