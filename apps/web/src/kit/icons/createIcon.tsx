import type { ReactNode, SVGProps } from "react";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  /** Width and height in px (default 24; most call sites size with `size-4` classes instead). */
  size?: number | string;
}

/** An icon component: what every `@/kit/icons` export is. */
export type IconType = ((props: IconProps) => ReactNode) & { displayName?: string };

/** A Playroom line icon: 24×24, 2px round stroke in currentColor (doc 13). */
export function createIcon(name: string, paths: ReactNode): IconType {
  // biome-ignore lint/correctness/noComponentHookFactories: called once per icon at module load, never during render
  function Icon({ size = 24, strokeWidth = 2, ...props }: IconProps) {
    return (
      // biome-ignore lint/a11y/noSvgWithoutTitle: decorative (aria-hidden) unless the caller passes an aria-label
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={props["aria-label"] ? undefined : true}
        data-icon={name}
        {...props}
      >
        {paths}
      </svg>
    );
  }
  Icon.displayName = `${name}Icon`;
  return Icon;
}
