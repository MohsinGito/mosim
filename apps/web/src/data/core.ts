import { useSyncExternalStore } from "react";
import type { RpcMethod, RpcMethods } from "@/generated/rpc";
import { coreUrls } from "@/lib/core";
import { CoreClient, type SocketStatus } from "./client";

/** The app's one connection to the core. */
export const core = new CoreClient(coreUrls.ws);

/** Calls the core; `timeoutMs` for the few calls that run long (a generated video). */
export function rpc<M extends RpcMethod>(
  method: M,
  params: RpcMethods[M]["params"],
  timeoutMs?: number,
): Promise<RpcMethods[M]["result"]> {
  return core.call(method, params, timeoutMs);
}

export function useSocketStatus(): SocketStatus {
  return useSyncExternalStore(
    (notify) => core.onStatus(notify),
    () => core.status,
  );
}
