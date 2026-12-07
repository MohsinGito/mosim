/**
 * The bundled retention tool Mosim's core runs under node (doc 22): one JSON request on stdin,
 * one JSON answer on stdout. It reads nothing from disk; the core passes the files and traces.
 *
 * Requests: `{ op: "sim", input, now, set?, previous? }` → `{ lines, fingerprint, label }`;
 * `{ op: "leaks", input, now, set? }` → `{ lines, top? }` (`top`: the first leak, for "Agent drives").
 */
import { readFileSync } from "node:fs";
import { analyze, type Fingerprint, fingerprint, labelText, summaryLines } from "./analyze";
import type { RetentionInput } from "./types";

interface Request {
  op: "sim" | "leaks";
  input: RetentionInput;
  now: number;
  set?: string;
  previous?: Fingerprint | null;
}

function sourceText(source: "real" | "bots" | "simulated", a: ReturnType<typeof analyze>): string {
  if (source === "real") return a.measured.origin === "real" ? "real players" : "your plays";
  if (source === "bots") return `measured (${a.botRuns} bot runs)`;
  return labelText(a.label);
}

function run(req: Request): unknown {
  const a = analyze(req.input, { now: req.now, ...(req.set ? { set: req.set } : {}) });
  if (req.op === "leaks") {
    const lines = a.leaks.map((l) => `${l.kind}:${l.id} | ${l.text} | ${sourceText(l.source, a)}`);
    if (a.notEnough > 0)
      lines.push(`${a.notEnough} more points lost players: not enough players yet`);
    if (lines.length === 0)
      lines.push(
        a.measured.players === 0 && a.botRuns === 0
          ? "No leaks: no plays or bot runs yet, and a what-if never makes a leak"
          : "No leaks measured",
      );
    const top = a.leaks[0];
    return {
      lines,
      ...(top
        ? {
            top: {
              kind: top.kind,
              id: top.id,
              text: top.text,
              source: top.source,
              types: top.types.slice(0, 3).map((t) => t.name),
              label: sourceText(top.source, a),
            },
          }
        : {}),
    };
  }
  return {
    lines: summaryLines(a, req.previous ?? null),
    fingerprint: fingerprint(a),
    label: a.label.kind,
  };
}

try {
  const req = JSON.parse(readFileSync(0, "utf8")) as Request;
  process.stdout.write(JSON.stringify(run(req)));
} catch (e) {
  process.stdout.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
  process.exitCode = 1;
}
