/**
 * What the retention core reads (doc 22): the files as written and one trace per player with dev
 * plays. Mirrors `RetentionState` in `crates/engine/src/retention.rs`, which folds the plays.
 */

export type Row = { [key: string]: unknown };

export interface RetentionFiles {
  steps: Row[];
  levels: Row[];
  sets: Row[];
  players: Row[];
}

export interface LevelTrace {
  starts: number;
  fails: number;
  dones: number;
  attempt_ms: number;
  timed: number;
}

export interface PlayerTrace {
  player: string;
  first: number;
  last: number;
  days: number[];
  sessions: number;
  play_ms: number;
  steps: string[];
  level_order: string[];
  levels: { [id: string]: LevelTrace | undefined };
  at?: string | null;
  errors: number;
  long_frames: number;
  /** `dev` (your plays over the live link) or `real` (players from the game's adapter). */
  origin?: "dev" | "real";
  /** Split-test variants the player was in, by test id. */
  variants?: { [test: string]: string | undefined };
}

/** One level as one bot run played it (`BotLevelResult` in `core/bot.ts`). */
export interface BotLevelRun {
  attempts: number;
  passes: number;
  fails: number;
  deadEnds: number;
  timeouts: number;
  attemptMs: number;
  timed: number;
  reached: boolean;
  driver: boolean;
  scenario: boolean;
}

/** One bot run: a player type and a seed on the current build. */
export interface BotRun {
  type: string;
  seed: number;
  levels: { [id: string]: BotLevelRun | undefined };
  steps: { [id: string]: number | undefined };
  firstRewardMs?: number | null;
  errors: string[];
  ms: number;
}

export interface RetentionInput {
  files: RetentionFiles;
  traces: PlayerTrace[];
  /** Bot runs on the current build. */
  bots?: BotRun[];
  /** The player files were calibrated on this many real players and not edited since. */
  calibrated?: { players: number } | null;
  /** Which plays to measure; default: real players when there are any, else your dev plays. */
  origin?: "dev" | "real";
}

/** Where a number came from (doc 22, the rule): players, bot runs, or the user's own guess. */
export type Source = "real" | "bots" | "declared";

/** A share with its 95% range. `null` range: not enough players to tell. */
export interface Share {
  k: number;
  n: number;
  value: number;
  lo: number;
  hi: number;
  /** The range is too wide to tell anything ("not enough players yet"). */
  wide: boolean;
}
