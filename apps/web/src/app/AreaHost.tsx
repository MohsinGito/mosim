import { Component, type ReactNode, Suspense, useState } from "react";
import { SharedScene } from "@/areas/play/SharedScene";
import { Button, EmptyState, Skeleton } from "@/kit";
import { cn } from "@/lib/utils";
import { type AreaId, useApp } from "@/stores/app";
import { AREAS } from "./areas";

/**
 * Areas that run the game: they stay mounted after their first visit (doc 12, doc 18). The game
 * and the Scene view themselves are shared (`SharedGame` in the shell, `SharedScene`), placed
 * over a tab's slot.
 */
const KEEP_ALIVE: readonly AreaId[] = ["play"];

/**
 * Renders the active area. Play stays mounted after their first visit (hidden with
 * `content-visibility`), so the game keeps its state; other areas unmount but their data stays
 * in the topic cache, so coming back paints at once (doc 12).
 */
export function AreaHost() {
  const active = useApp((s) => s.route.area);
  const [visited, setVisited] = useState<readonly AreaId[]>(
    KEEP_ALIVE.includes(active) ? [active] : [],
  );
  if (KEEP_ALIVE.includes(active) && !visited.includes(active)) setVisited([...visited, active]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {AREAS.map((a) => {
        const isActive = a.id === active;
        const keepAlive = visited.includes(a.id);
        if (!isActive && !keepAlive) return null;
        return (
          <section
            key={a.id}
            aria-label={a.label}
            aria-hidden={!isActive}
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col",
              !isActive && "pointer-events-none invisible absolute inset-0",
            )}
            style={{ contentVisibility: isActive ? "visible" : "hidden" }}
          >
            <AreaBoundary area={a.label}>
              <Suspense fallback={<Skeleton lines={4} className="p-6" />}>
                <a.Component />
              </Suspense>
            </AreaBoundary>
          </section>
        );
      })}
      <SharedScene />
    </div>
  );
}

class AreaBoundary extends Component<
  { area: string; children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (this.state.error) {
      return (
        <EmptyState
          art="compass"
          title={`${this.props.area} hit a problem`}
          action={<Button onClick={() => this.setState({ error: null })}>Try again</Button>}
        >
          {this.state.error.message}
        </EmptyState>
      );
    }
    return this.props.children;
  }
}
