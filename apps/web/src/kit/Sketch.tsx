import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type SketchColors, sketchSrc, themeColors } from "@/lib/sketch";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/stores/preferences";

/** The theme's token values, read again when the theme or accent changes. */
function useThemeColors(): SketchColors {
  const theme = usePreferences((s) => s.theme);
  const accent = usePreferences((s) => s.accent);
  const [colors, setColors] = useState<SketchColors>(themeColors);
  useEffect(() => {
    // `<html>` gets the new tokens when the change applies: read them on the next frame.
    void theme;
    void accent;
    const frame = requestAnimationFrame(() => setColors(themeColors()));
    return () => cancelAnimationFrame(frame);
  }, [theme, accent]);
  return colors;
}

/**
 * An agent-drawn SVG (a task request's sketch) in the theme's colours, shown as an image so it
 * runs nothing. `fallback` shows when there is none or it isn't an SVG.
 */
export function Sketch({
  svg,
  fallback,
  className,
}: {
  svg: string | null | undefined;
  fallback?: ReactNode;
  className?: string;
}) {
  const colors = useThemeColors();
  const src = useMemo(() => (svg ? sketchSrc(svg, colors) : null), [svg, colors]);
  if (!src) return <>{fallback ?? null}</>;
  return <img src={src} alt="" draggable={false} className={cn("object-contain", className)} />;
}
