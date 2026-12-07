import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { Search, X } from "@/kit/icons";
import { cn } from "@/lib/utils";

const field =
  "w-full rounded-[var(--radius-control)] border border-line bg-surface-2 text-base text-fg shadow-raised placeholder:text-faint transition-colors duration-[var(--dur-fast)] hover:border-line-2 focus:border-[color-mix(in_srgb,var(--accent)_60%,var(--line-2))] focus:outline-none disabled:opacity-50";

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }
>(function Input({ className, mono, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cn(field, "h-[var(--control-h)] px-2", mono && "font-mono text-sm", className)}
      spellCheck={false}
      {...rest}
    />
  );
});

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }
>(function Textarea({ className, mono, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        field,
        "resize-none px-2.5 py-2 leading-5",
        mono && "font-mono text-sm leading-[18px]",
        className,
      )}
      {...rest}
    />
  );
});

export function SearchInput({
  value,
  onChange,
  placeholder = "Filter",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint"
          aria-hidden
        />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          className={cn(field, "h-[var(--control-h)] pr-7 pl-8")}
          onKeyDown={(e) => {
            if (e.key === "Escape" && value) {
              e.stopPropagation();
              onChange("");
            }
          }}
        />
        {value ? (
          <button
            type="button"
            aria-label="Clear"
            onClick={() => onChange("")}
            className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded-[var(--radius-small)] text-faint hover:text-fg"
          >
            <X className="size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A label with a control and an optional hint underneath. */
export function Field({
  label,
  hint,
  children,
  className,
  htmlFor,
}: {
  label: string;
  hint?: string | undefined;
  children: React.ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-muted">
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-faint">{hint}</p> : null}
    </div>
  );
}
