import { Economy, type Json, type JsonObject } from "@mosim/runtime";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { rpc, useSocketStatus } from "@/data/core";
import { useProject, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { EconomyFile } from "@/generated/EconomyFile";
import { type SimResult, simulate } from "./sim";

/** The known lists, in the order the Economy tab shows them. */
export const LISTS = ["currencies", "sources", "sinks", "unlocks", "tuning"] as const;
export type ListName = (typeof LISTS)[number];

export interface EconomyFiles {
  /** Every file under `.mosim/content/economy/` with whether it's copied from a reference. */
  files: EconomyFile[];
  /** `file id → JSON or CSV text`, as the runtime bundles them. */
  economyFiles: Record<string, Json>;
  /** `curve id → CSV text`. */
  curveFiles: Record<string, string>;
}

export interface EconomyData extends EconomyFiles {
  economy: Economy;
  curves: string[];
  sim: SimResult;
  /** The project's content folder (`mosim`). */
  content: string;
}

/** Builds the runtime's `Economy` and the simulation over a set of files. */
export function economyOf(files: Pick<EconomyFiles, "economyFiles" | "curveFiles">) {
  const economy = new Economy(
    () => files.economyFiles,
    () => files.curveFiles,
  );
  const curves = Object.keys(files.curveFiles).sort();
  return { economy, curves, sim: simulate(economy, curves) };
}

/**
 * Every economy file, read and parsed, with the game's `Economy` over them and a fresh simulation.
 * Refreshes when the core reports content changes (`useFileRefresh`).
 */
export function useEconomy(): EconomyData | undefined {
  const projectId = useProjectId();
  const project = useProject();
  const status = useSocketStatus();
  const content = project?.config.content ?? "mosim";
  const list = useRpc("economy.files", projectId ? { project: projectId } : null);
  const files = list.data?.files ?? [];
  const read = useQueries({
    queries: files.map((f) => ({
      queryKey: ["file.read", { project: projectId, path: `${content}/${f.file}` }],
      queryFn: () => rpc("file.read", { project: projectId ?? "", path: `${content}/${f.file}` }),
      enabled: Boolean(projectId) && status === "open",
      staleTime: 2_000,
    })),
    combine: (results) => ({
      texts: results.map((r) => r.data?.text),
      stamp: results.map((r) => r.dataUpdatedAt).join(","),
    }),
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stamps say when the texts change
  return useMemo(() => {
    const texts = read.texts;
    if (!list.data || texts.some((t) => t === undefined)) return undefined;
    const economyFiles: Record<string, Json> = {};
    const curveFiles: Record<string, string> = {};
    files.forEach((f, i) => {
      const text = texts[i] ?? "";
      if (f.kind === "curve") curveFiles[f.id] = text;
      else if (f.file.endsWith(".csv")) economyFiles[f.id] = text;
      else {
        try {
          economyFiles[f.id] = JSON.parse(text) as Json;
        } catch {
          // the schema check reports invalid JSON
        }
      }
    });
    const built = economyOf({ economyFiles, curveFiles });
    return { files, economyFiles, curveFiles, content, ...built };
  }, [list.data, read.stamp, content]);
}

/** The raw rows of a list file (`sources`), as written (for patch pointers). */
export function rawRows(data: EconomyFiles, name: string): JsonObject[] {
  const v = data.economyFiles[name];
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  const rows = (v as JsonObject)[name];
  return Array.isArray(rows) ? (rows as JsonObject[]) : [];
}

export function fileOf(data: EconomyFiles, path: string): EconomyFile | undefined {
  return data.files.find((f) => f.file === path);
}

async function call<T>(p: Promise<T>, ok?: string): Promise<T | null> {
  try {
    const out = await p;
    if (ok) toast.success(ok);
    return out;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

/**
 * Sets one field of one row. A copied file keeps it as a change on the copy (a transform the
 * mapping applies); our own file gets a live patch, so the running game picks it up at once.
 */
export async function setField(
  project: string,
  data: EconomyFiles,
  list: string,
  index: number,
  path: string[],
  value: Json,
): Promise<void> {
  const file = `economy/${list}.json`;
  const row = rawRows(data, list)[index];
  const generated = fileOf(data, file)?.generated;
  if (generated) {
    if (path.length !== 1 || row?.id === undefined) {
      toast.error(
        "Copied rows change one plain column at a time. Make the file ours to edit more.",
      );
      return;
    }
    await call(
      rpc("economy.change", {
        project,
        file,
        op: "set",
        field: path[0] ?? "",
        value,
        where: { id: row.id },
      }),
    );
    return;
  }
  const exists = path.reduce<unknown>(
    (o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined),
    row,
  );
  const pointer = `/${list}/${index}/${path.map((k) => k.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
  await call(
    rpc("content.patch", {
      project,
      file,
      ops: [{ op: exists === undefined ? "add" : "replace", path: pointer, value }],
      label: `Change ${row?.id ?? list} ${path.join(".")}`,
    }),
  );
}

/** Adds a row to a list file, creating the file when it doesn't exist yet. */
export async function addRow(
  project: string,
  data: EconomyFiles,
  list: ListName,
  row: JsonObject,
): Promise<void> {
  const file = `economy/${list}.json`;
  const exists = data.economyFiles[list] !== undefined;
  const ops = exists
    ? [{ op: "add", path: `/${list}/-`, value: row }]
    : [
        { op: "add", path: "/$schema", value: "https://mosim.dev/schema/economy.json" },
        { op: "add", path: `/${list}`, value: [row] },
      ];
  await call(rpc("content.patch", { project, file, ops, label: `Add ${row.id ?? list}` }));
}

export async function removeRow(project: string, list: string, index: number, id: string) {
  await call(
    rpc("content.patch", {
      project,
      file: `economy/${list}.json`,
      ops: [{ op: "remove", path: `/${list}/${index}` }],
      label: `Remove ${id}`,
    }),
  );
}

export async function makeOurs(project: string, file: string) {
  await call(rpc("economy.detach", { project, file }), "It's yours now: edit it freely");
}

export async function writeCsv(project: string, file: string, text: string) {
  await call(rpc("economy.write", { project, file, text }));
}
