import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { CoreError } from "@/data/client";
import { rpc, useSocketStatus } from "@/data/core";
import { useJsonFile } from "@/data/files";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { CallResult } from "@/generated/CallResult";
import type { OpsCallParams } from "@/generated/OpsCallParams";
import type { Widget } from "@/generated/Widget";
import { getPointer, isObject, type JsonSchema, schemaBeside, splitRef } from "./model";

export interface WidgetData {
  value: unknown;
  /** When the value was computed (ms), for function data. */
  at: number | undefined;
  ms: number | undefined;
  cached: boolean;
  loading: boolean;
  error: string | undefined;
  refresh: () => Promise<void>;
}

/**
 * A function's result through the daemon's cache. The key carries the adapter's hash, so a code
 * change fetches again; the view's refresh time refetches while it is open.
 */
export function useCall(
  section: string,
  fn: string | undefined,
  args: Record<string, unknown> | undefined,
  refresh: number,
  hash: string | undefined,
) {
  const projectId = useProjectId();
  const status = useSocketStatus();
  const client = useQueryClient();
  const params: OpsCallParams | null =
    fn && projectId ? { project: projectId, section, fn, args: args ?? {}, maxAge: refresh } : null;
  const key = useMemo(() => ["ops.call", params, hash ?? ""], [params, hash]);
  const query = useQuery<CallResult, CoreError>({
    queryKey: key,
    queryFn: () => rpc("ops.call", params as OpsCallParams),
    enabled: params !== null && status === "open",
    staleTime: refresh * 1000,
    refetchInterval: refresh > 0 ? refresh * 1000 : false,
    retry: false,
  });
  const run = useCallback(async () => {
    if (!params) return;
    try {
      client.setQueryData(key, await rpc("ops.call", { ...params, maxAge: 0 }));
    } catch {
      await client.invalidateQueries({ queryKey: key });
    }
  }, [client, key, params]);
  return { query, run };
}

/** A widget's data: its function, else its file (+ pointer), else its own `text`. */
export function useWidgetData(
  section: string,
  widget: Widget,
  refresh: number,
  hash: string | undefined,
): WidgetData {
  const { query, run } = useCall(section, widget.fn, widget.args, refresh, hash);
  const projectId = useProjectId();
  const wantsFile = !widget.fn && widget.file ? widget.file : null;
  const isJson = wantsFile?.endsWith(".json") ?? false;
  const json = useJsonFile<unknown>(isJson ? wantsFile : null);
  const raw = useRpc(
    "file.read",
    projectId && wantsFile && !isJson ? { project: projectId, path: wantsFile } : null,
  );
  if (widget.fn) {
    return {
      value: query.data?.value,
      at: query.data?.at,
      ms: query.data?.ms,
      cached: query.data?.cached ?? false,
      loading: query.isLoading,
      error: query.error?.message,
      refresh: run,
    };
  }
  const noop = async () => {};
  if (wantsFile && isJson) {
    return {
      value: getPointer(json.data, widget.pointer),
      at: undefined,
      ms: undefined,
      cached: false,
      loading: json.loading,
      error: json.error,
      refresh: noop,
    };
  }
  if (wantsFile) {
    return {
      value: raw.data?.text,
      at: undefined,
      ms: undefined,
      cached: false,
      loading: raw.isLoading,
      error: raw.error?.message,
      refresh: noop,
    };
  }
  return {
    value: widget.text,
    at: undefined,
    ms: undefined,
    cached: false,
    loading: false,
    error: undefined,
    refresh: noop,
  };
}

/**
 * A form's schema: inline, a project path (`file.json#/pointer`), or for `.mosim/content/ops/<id>.json`
 * the schema beside it. `root` resolves `$ref`s.
 */
export function useSchema(
  schema: Widget["schema"],
  file: string | undefined,
): { schema: JsonSchema | undefined; root: unknown; loading: boolean; path: string | undefined } {
  const ref = typeof schema === "string" ? splitRef(schema) : null;
  const path = ref?.path ?? (schema === undefined && file ? schemaBeside(file) : undefined);
  const loaded = useJsonFile<unknown>(path ?? null);
  if (isObject(schema)) return { schema, root: schema, loading: false, path: undefined };
  const target = getPointer(loaded.data, ref?.pointer);
  return {
    schema: isObject(target) ? target : undefined,
    root: loaded.data,
    loading: loaded.loading,
    path,
  };
}

/** "just now", "3 min ago". */
export function ago(at: number | undefined): string {
  if (!at) return "";
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}
