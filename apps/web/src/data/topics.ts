import { useSyncExternalStore } from "react";
import { core } from "./core";

interface TopicEntry {
  data: unknown;
  error: string | undefined;
  /** Components reading this topic. */
  refs: number;
  unsubscribe: (() => void) | undefined;
  listeners: Set<() => void>;
  /** Pending release timer, so a quick unmount/mount (tab switch) keeps the subscription. */
  release: ReturnType<typeof setTimeout> | undefined;
}

/** Keep a topic's subscription this long after its last reader unmounts. */
const LINGER_MS = 15_000;
/** Closed topics whose last state is kept for an instant return; older ones are dropped. */
const KEEP_CLOSED = 24;
const entries = new Map<string, TopicEntry>();
/** Closed topics, oldest first. */
const closed = new Set<string>();

function entry(topic: string): TopicEntry {
  let e = entries.get(topic);
  if (!e) {
    e = {
      data: undefined,
      error: undefined,
      refs: 0,
      unsubscribe: undefined,
      listeners: new Set(),
      release: undefined,
    };
    entries.set(topic, e);
  }
  return e;
}

function retain(topic: string, listener: () => void): () => void {
  const e = entry(topic);
  e.listeners.add(listener);
  e.refs += 1;
  closed.delete(topic);
  clearTimeout(e.release);
  e.release = undefined;
  if (!e.unsubscribe) {
    e.unsubscribe = core.subscribe(topic, (data, error) => {
      e.data = error ? e.data : data;
      e.error = error;
      if (error) {
        // The core ends a subscription that fails; drop ours too, or a later reader would wait
        // on it forever instead of subscribing again.
        e.unsubscribe?.();
        e.unsubscribe = undefined;
      }
      for (const l of e.listeners) l();
    });
  }
  return () => {
    e.listeners.delete(listener);
    e.refs -= 1;
    if (e.refs === 0) {
      e.release = setTimeout(() => {
        if (e.refs === 0) {
          e.unsubscribe?.();
          e.unsubscribe = undefined;
          // A closed session's transcript is big and rarely reopened: its state goes too, and
          // the next reader subscribes and gets it fresh. Other parts stay for an instant return,
          // the last few only, so opening many things (characters, boards) doesn't pile them up.
          if (topic.includes("/session/")) entries.delete(topic);
          else closed.add(topic);
          for (const old of closed) {
            if (closed.size <= KEEP_CLOSED) break;
            closed.delete(old);
            if (entries.get(old)?.refs === 0) entries.delete(old);
          }
        }
      }, LINGER_MS);
    }
  };
}

const noop = () => () => {};

/**
 * Reads a topic's latest state and re-renders when it changes. Two components reading the same
 * topic share one subscription. Pass `null` to read nothing.
 */
export function useTopic<T>(topic: string | null): T | undefined {
  return useSyncExternalStore(topic ? (notify) => retain(topic, notify) : noop, () =>
    topic ? (entries.get(topic)?.data as T | undefined) : undefined,
  );
}
