import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/** Compact markdown for cards and prompts: Inter 13 at a 68ch measure (doc 13). */
const DENSE = [
  "max-w-[68ch] text-base",
  "[&_h1]:mt-0 [&_h1]:mb-3 [&_h1]:text-md [&_h1]:font-semibold",
  "[&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold",
  "[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-base [&_h3]:font-semibold",
  "[&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_li]:marker:text-faint",
  "[&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm [&_td]:border-b [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_th]:border-b [&_th]:border-line-2 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted",
];

/**
 * Documents (Docs, Direction, views) the way an editor's markdown preview shows them: the full
 * width of the panel, ruled h1/h2, ruled tables with a header row.
 */
const DOC = [
  "text-doc [overflow-wrap:break-word] [&_:not(pre)>code]:[overflow-wrap:anywhere]",
  "[&>*:first-child]:mt-0",
  "[&_h1]:mt-8 [&_h1]:mb-4 [&_h1]:border-b [&_h1]:border-line [&_h1]:pb-2 [&_h1]:font-display [&_h1]:text-[2em] [&_h1]:leading-tight [&_h1]:font-semibold",
  "[&_h2]:mt-8 [&_h2]:mb-3 [&_h2]:border-b [&_h2]:border-line [&_h2]:pb-1.5 [&_h2]:text-[1.5em] [&_h2]:leading-tight [&_h2]:font-semibold",
  "[&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-[1.25em] [&_h3]:font-semibold",
  "[&_h4]:mt-5 [&_h4]:mb-2 [&_h4]:font-semibold [&_h5]:mt-4 [&_h5]:font-semibold [&_h6]:mt-4 [&_h6]:text-muted",
  "[&_p]:my-3 [&_p]:leading-[1.65]",
  "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-7 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-7 [&_li]:my-1 [&_li]:leading-[1.6] [&_li]:marker:text-faint [&_li>ul]:my-1 [&_li>ol]:my-1",
  "[&_strong]:font-semibold [&_strong]:text-fg",
  "[&_table]:my-4 [&_table]:block [&_table]:w-max [&_table]:max-w-full [&_table]:overflow-auto [&_table]:border-collapse [&_table]:text-sm",
  "[&_th]:border [&_th]:border-line-2 [&_th]:bg-surface-2 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold",
  "[&_td]:border [&_td]:border-line [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_tr:nth-child(even)_td]:bg-surface",
];

/** Readable markdown: documents fill their panel like an editor preview; `dense` is compact. */
export function Markdown({
  children,
  className,
  dense,
}: {
  children: string;
  className?: string;
  dense?: boolean;
}) {
  return (
    <div
      className={cn(
        "selectable min-w-0 text-fg",
        dense ? DENSE : DOC,
        "[&_a]:text-info [&_a]:underline-offset-2 hover:[&_a]:underline",
        "[&_code]:rounded-[var(--radius-small)] [&_code]:bg-surface-3 [&_code]:px-1.5 [&_code]:py-px [&_code]:font-mono [&_code]:text-[0.86em]",
        "[&_pre]:my-4 [&_pre]:overflow-auto [&_pre]:rounded-[var(--radius-card)] [&_pre]:border [&_pre]:border-line [&_pre]:bg-bg-2 [&_pre]:p-4 [&_pre]:leading-normal [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_blockquote]:my-4 [&_blockquote]:rounded-[var(--radius-control)] [&_blockquote]:bg-surface-2 [&_blockquote]:px-4 [&_blockquote]:py-2 [&_blockquote]:text-muted",
        "[&_hr]:my-8 [&_hr]:border-line [&_input]:mr-1.5 [&_input]:accent-[var(--accent)]",
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  );
}

/** Drops YAML frontmatter from a markdown file. */
export function stripFrontmatter(text: string): string {
  if (!text.startsWith("---")) return text;
  const end = text.indexOf("\n---", 3);
  return end === -1 ? text : text.slice(text.indexOf("\n", end + 1) + 1).replace(/^\s+/, "");
}
