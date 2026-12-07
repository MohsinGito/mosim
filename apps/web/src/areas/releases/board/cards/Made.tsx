import type { CardView } from "@/generated/CardView";

/** How it's made: the pattern, the art it uses (marked when still to be made) and the code. */
export function Made({ view }: { view: CardView }) {
  const made = view.made;
  if (!made) return <p className="p-3 text-sm text-faint">Not written yet.</p>;
  return (
    <div className="grid size-full content-start gap-3 overflow-auto p-3 text-sm" data-ui>
      <Part title="Pattern" text={made.pattern} />
      <section className="grid gap-1">
        <h4 className="text-2xs font-semibold tracking-wide text-faint uppercase">Art</h4>
        {made.art.length === 0 ? (
          <span className="text-faint">None</span>
        ) : (
          <ul className="flex flex-wrap gap-1">
            {made.art.map((a) => (
              <li
                key={a.name}
                className="rounded-full border border-line-2 px-2 py-0.5 text-xs text-fg"
              >
                {a.name}
                {a.src ? null : <span className="text-warn"> · to make</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <Part title="Code" text={made.code} />
    </div>
  );
}

function Part({ title, text }: { title: string; text: string }) {
  return (
    <section className="grid gap-1">
      <h4 className="text-2xs font-semibold tracking-wide text-faint uppercase">{title}</h4>
      <p className={text.trim() ? "text-fg" : "text-faint"}>{text.trim() || "Not said"}</p>
    </section>
  );
}
