/**
 * Split tests (doc 22): each variant's funnel and day-1 return from the players the runtime put in
 * it, as ranges. A winner is named only when its ranges no longer overlap another's in its favour
 * (and nowhere against it); until then it says "not enough players yet". The user applies the
 * winner; agents never do (doc 09).
 */
import { measure, str } from "./funnel";
import type { RetentionInput, Row, Share } from "./types";

export interface VariantResult {
  name: string;
  players: number;
  /** Share of the variant's players reaching each step and level. */
  points: { id: string; label: string; share: Share }[];
  d1: Share | null;
}

export interface SplitResult {
  id: string;
  config: string;
  status: string;
  variants: VariantResult[];
  winner: string | null;
  /** One line in player words. */
  says: string;
}

type Metric = { key: string; label: string; share: Share };

function metrics(v: VariantResult): Metric[] {
  return [
    ...v.points.map((p) => ({ key: p.id, label: p.label, share: p.share })),
    ...(v.d1 ? [{ key: "d1", label: "Day 1 return", share: v.d1 }] : []),
  ];
}

/** Where `a` is clearly ahead of `b` and where it is clearly behind. */
function versus(a: VariantResult, b: VariantResult): { ahead: string[]; behind: string[] } {
  const bm = new Map(metrics(b).map((m) => [m.key, m.share]));
  const ahead: string[] = [];
  const behind: string[] = [];
  for (const m of metrics(a)) {
    const o = bm.get(m.key);
    if (!o || m.share.wide || o.wide) continue;
    if (m.share.lo > o.hi) ahead.push(m.label);
    else if (m.share.hi < o.lo) behind.push(m.label);
  }
  return { ahead, behind };
}

/** Results of every test in `ops/split-tests.json` (its `tests` rows). */
export function splitResults(input: RetentionInput, tests: Row[], now: number): SplitResult[] {
  return tests.flatMap((t): SplitResult[] => {
    const id = str(t.id);
    const config = str(t.config);
    const names = Array.isArray(t.variants)
      ? t.variants.filter((v): v is string => typeof v === "string")
      : [];
    if (!id || !config || names.length < 2) return [];
    const variants = names.map((name): VariantResult => {
      const m = measure(
        { ...input, traces: input.traces.filter((tr) => tr.variants?.[id] === name) },
        now,
      );
      return {
        name,
        players: m.players,
        points: [...m.steps, ...m.levels].map((p) => ({
          id: p.id,
          label: p.label,
          share: p.share,
        })),
        d1: m.days.find((d) => d.day === 1)?.share ?? null,
      };
    });
    let winner: string | null = null;
    let why: string[] = [];
    for (const v of variants) {
      const others = variants.filter((o) => o !== v);
      const results = others.map((o) => versus(v, o));
      if (results.every((r) => r.ahead.length > 0 && r.behind.length === 0)) {
        winner = v.name;
        why = [...new Set(results.flatMap((r) => r.ahead))];
        break;
      }
    }
    const total = variants.reduce((a, v) => a + v.players, 0);
    const says = winner
      ? `${winner} keeps more players at ${why.slice(0, 3).join(", ")} (ranges no longer overlap)`
      : total === 0
        ? "No players in this test yet"
        : "Not enough players yet";
    return [{ id, config, status: str(t.status) ?? "running", variants, winner, says }];
  });
}
