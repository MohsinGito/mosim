import { type UseQueryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { RpcMethod, RpcMethods } from "@/generated/rpc";
import type { CoreError } from "./client";
import { rpc, useSocketStatus } from "./core";

/**
 * A one-shot RPC as a query (cached, de-duplicated, never polled). Live data comes from topics
 * instead; use this for lookups like `index.where` or `file.read`.
 */
export function useRpc<M extends RpcMethod>(
  method: M,
  params: RpcMethods[M]["params"] | null,
  options?: Omit<UseQueryOptions<RpcMethods[M]["result"], CoreError>, "queryKey" | "queryFn">,
) {
  const status = useSocketStatus();
  return useQuery<RpcMethods[M]["result"], CoreError>({
    queryKey: [method, params],
    queryFn: () => rpc(method, params as RpcMethods[M]["params"]),
    enabled: params !== null && status === "open" && (options?.enabled ?? true),
    staleTime: 2_000,
    retry: false,
    ...options,
  });
}

/** An RPC that changes something. Errors show a toast unless `quiet`. */
export function useRpcMutation<M extends RpcMethod>(
  method: M,
  options?: { quiet?: boolean; invalidate?: RpcMethod[]; success?: string },
) {
  const client = useQueryClient();
  return useMutation<RpcMethods[M]["result"], CoreError, RpcMethods[M]["params"]>({
    mutationFn: (params) => rpc(method, params),
    onSuccess: () => {
      if (options?.success) toast.success(options.success);
      for (const m of options?.invalidate ?? []) void client.invalidateQueries({ queryKey: [m] });
    },
    onError: (error) => {
      if (!options?.quiet) toast.error(error.message);
    },
  });
}

/**
 * Agent CLIs with a newer version out (Settings · Tools). Asks npm, so it runs once an hour at
 * most; Update refreshes it.
 */
export function useToolUpdates() {
  return useRpc("tools.updates", {}, { staleTime: 3_600_000, refetchOnWindowFocus: false });
}
