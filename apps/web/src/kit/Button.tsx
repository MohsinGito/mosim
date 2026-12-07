import { cva, type VariantProps } from "class-variance-authority";
import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";
import type { IconType } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { Spinner } from "./Spinner";
import { Tooltip } from "./Tooltip";

const button = cva(
  "inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] border font-medium transition-[background-color,border-color,color,opacity] duration-[var(--dur-fast)] ease-out disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-accent text-accent-fg shadow-raised hover:bg-[color-mix(in_srgb,var(--accent)_88%,white)]",
        default:
          "border-line bg-surface-2 text-fg shadow-raised hover:border-line-2 hover:bg-surface-3",
        outline: "border-line-2 bg-transparent text-fg hover:bg-surface-2",
        ghost: "border-transparent bg-transparent text-muted hover:bg-surface-3 hover:text-fg",
        danger:
          "border-transparent bg-[color-mix(in_srgb,var(--bad)_16%,transparent)] text-bad hover:bg-[color-mix(in_srgb,var(--bad)_24%,transparent)]",
        iris: "border-transparent bg-iris text-white shadow-raised hover:bg-[color-mix(in_srgb,var(--iris)_88%,white)]",
      },
      size: {
        sm: "h-6 px-2 text-xs [&_svg]:size-3.5",
        md: "h-[var(--control-h)] px-2.5 text-base",
        lg: "h-9 px-4 text-md",
      },
    },
    defaultVariants: { variant: "default", size: "md" },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof button> {
  icon?: IconType;
  loading?: boolean;
  /** Keyboard hint shown after the label. */
  kbd?: string;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant,
    size,
    icon: Icon,
    loading,
    kbd,
    children,
    type = "button",
    disabled,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(button({ variant, size }), className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Spinner /> : Icon ? <Icon aria-hidden strokeWidth={1.75} /> : null}
      {children}
      {kbd ? <span className="ml-1 font-mono text-2xs opacity-60">{kbd}</span> : null}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconType;
  label: string;
  /** Keyboard shortcut shown in the tooltip. */
  shortcut?: string;
  active?: boolean;
  size?: "sm" | "md";
  tooltipSide?: "top" | "right" | "bottom" | "left";
  badge?: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon: Icon,
    label,
    shortcut,
    active,
    size = "md",
    className,
    tooltipSide = "bottom",
    badge,
    type = "button",
    ...rest
  },
  ref,
) {
  return (
    <Tooltip content={label} shortcut={shortcut} side={tooltipSide}>
      <button
        ref={ref}
        type={type}
        aria-label={label}
        aria-pressed={active}
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center rounded-[var(--radius-control)] text-muted transition-colors duration-[var(--dur-fast)] hover:bg-surface-3 hover:text-fg disabled:pointer-events-none disabled:opacity-40",
          size === "sm" ? "size-6 [&_svg]:size-3.5" : "size-[var(--control-h)] [&_svg]:size-4",
          active && "bg-selected hover:bg-selected-2 text-fg",
          className,
        )}
        {...rest}
      >
        <Icon aria-hidden strokeWidth={1.75} />
        {badge}
      </button>
    </Tooltip>
  );
});
