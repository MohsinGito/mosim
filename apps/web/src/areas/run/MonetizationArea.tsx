import catalogSchema from "@mosim/runtime/schemas/monetization.schema.json";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useTabName } from "@/app/gameTabs";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useJsonFile } from "@/data/files";
import { useContent, useItems, useMissing, useProject, useProjectId, useRun } from "@/data/project";
import type { RunSection } from "@/generated/RunSection";
import {
  AreaHeader,
  Badge,
  Button,
  Card,
  CardHead,
  confirmDelete,
  EmptyState,
  IconButton,
  PanelHead,
  Resizable,
  SearchInput,
  Segmented,
  Skeleton,
} from "@/kit";
import {
  CircleAlert,
  Crown,
  ExternalLink,
  Gem,
  ImagePlay,
  Plus,
  Star,
  Trash2,
  Zap,
} from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Usages } from "../shared/Usages";
import { TileImage, useTileData } from "../ui/Tiles";
import { CustomPage, pageName } from "./CustomPage";
import { MonetizationOverview } from "./MonetizationOverview";
import {
  formatValue,
  getPointer,
  isObject,
  type Json,
  type JsonSchema,
  patchOps,
  requiredProblems,
} from "./model";
import { SchemaForm } from "./SchemaForm";
import { ViewPage } from "./ViewPage";

type Obj = Record<string, unknown>;
type ListKey = "products" | "placements" | "triggers";

const ROOT = catalogSchema as unknown as JsonSchema;
const DEFS: Record<ListKey, JsonSchema> = {
  products: { $ref: "#/$defs/product" },
  placements: { $ref: "#/$defs/placement" },
  triggers: { $ref: "#/$defs/trigger" },
};
const KIND: Record<ListKey, string> = {
  products: "product",
  placements: "placement",
  triggers: "trigger",
};

/**
 * The game's catalog (doc 09): Products, Ads, Triggers and Rules edited as forms from the
 * catalog schema, where each id shows (layouts and code), a preview of the store screen, and
 * the game's own extra fields and views.
 */
export default function MonetizationArea() {
  const project = useProject();
  const run = useRun();
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const content = project?.config.content ?? "mosim";
  const file = `${content}/catalog/monetization.json`;
  const catalog = useJsonFile<Obj>(file);
  const section = run?.sections.find((s) => s.id === "monetization");
  const title = useTabName("monetization", "Monetization");
  const views = (section?.views ?? []).filter((v) => v.spec || v.page);
  const extras = section?.schemas ?? [];
  const runtime = project?.runtime ?? false;
  // A game off the runtime keeps purchases and ads in its own files: the catalog tabs show
  // only once its catalog has something (its pages show the rest).
  const hasCatalog =
    catalog.data !== undefined &&
    (runtime ||
      (["products", "placements", "triggers"] as const).some((k) => count(catalog.data, k)));
  const tabs = [
    { value: "overview", label: "Overview" },
    ...(hasCatalog
      ? [
          {
            value: "products",
            label: "Products",
            badge: <TabCount n={count(catalog.data, "products")} />,
          },
          {
            value: "placements",
            label: "Ads",
            badge: <TabCount n={count(catalog.data, "placements")} />,
          },
          {
            value: "triggers",
            label: "Offers",
            badge: <TabCount n={count(catalog.data, "triggers")} />,
          },
          { value: "rules", label: "Rules" },
        ]
      : []),
    ...extras.map((p) => ({
      value: `extra:${p}`,
      label: extraName(p),
      badge: undefined,
    })),
    ...views.map((v) => ({
      value: `view:${v.id}`,
      label: v.spec?.title ?? pageName(v.id),
    })),
  ];
  const [tab = "overview", item] = path;

  if (catalog.loading) return <Skeleton lines={6} className="p-8" />;
  const save = async (ops: object[], label: string) => {
    if (!project || ops.length === 0) return;
    try {
      await rpc("content.patch", {
        project: project.id,
        file: "catalog/monetization.json",
        ops: ops as never[],
        label,
      });
      toast.success("Saved to the catalog");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const createCatalog = () =>
    project &&
    void rpc("content.patch", {
      project: project.id,
      file: "catalog/monetization.json",
      ops: [
        { op: "add", path: "/$schema", value: "https://mosim.dev/schema/monetization.json" },
        { op: "add", path: "/products", value: [] },
        { op: "add", path: "/placements", value: [] },
        { op: "add", path: "/triggers", value: [] },
        { op: "add", path: "/rules", value: {} },
      ],
      label: "Create the catalog",
    }).then(() => navigate("monetization", ["products"]));
  const onCatalog = hasCatalog && catalog.data !== undefined;

  return (
    <>
      <AreaHeader
        title={title}
        tabs={
          tabs.length > 1 ? (
            <Segmented<string>
              value={tab}
              onChange={(t) => navigate("monetization", [t])}
              options={tabs.map((t) => ({
                value: t.value,
                label: t.badge ? (
                  <>
                    {t.label}
                    {t.badge}
                  </>
                ) : (
                  t.label
                ),
              }))}
              label="Monetization view"
            />
          ) : null
        }
      />
      {tab === "overview" ||
      (!onCatalog && ["products", "placements", "triggers", "rules"].includes(tab)) ? (
        <MonetizationOverview
          catalog={catalog.data}
          section={section}
          runtime={runtime}
          open={(t, id) => navigate("monetization", id ? [t, id] : [t])}
          createCatalog={createCatalog}
        />
      ) : catalog.data && (tab === "products" || tab === "placements" || tab === "triggers") ? (
        <ListTab
          list={tab}
          catalog={catalog.data}
          selected={item}
          onSelect={(id) => navigate("monetization", [tab, id])}
          save={save}
        />
      ) : catalog.data && tab === "rules" ? (
        <FormPane
          title="Rules"
          description="Global caps and first-buy logic the game applies to every offer."
          schema={{ $ref: "#/properties/rules" }}
          root={ROOT}
          value={(catalog.data.rules ?? {}) as Json}
          pointer="/rules"
          save={save}
        />
      ) : catalog.data && tab.startsWith("extra:") ? (
        <ExtraTab path={tab.slice(6)} catalog={catalog.data} save={save} />
      ) : section && tab.startsWith("view:") ? (
        <ViewTab section={section} id={tab.slice(5)} />
      ) : null}
    </>
  );
}

function TabCount({ n }: { n: number | undefined }) {
  if (n === undefined) return null;
  return <span className="font-normal tabular-nums text-faint">{n.toLocaleString("en-US")}</span>;
}

function count(catalog: Obj | undefined, key: ListKey): number | undefined {
  const list = catalog?.[key];
  return Array.isArray(list) ? list.length : undefined;
}

/** `.mosim/sections/monetization/schema/vip.schema.json` → "Vip". */
function extraName(path: string): string {
  const name =
    path
      .split("/")
      .pop()
      ?.replace(/\.schema\.json$|\.json$/, "") ?? path;
  return name === "extra" ? "Extra" : name.charAt(0).toUpperCase() + name.slice(1);
}

function ListTab({
  list,
  catalog,
  selected,
  onSelect,
  save,
}: {
  list: ListKey;
  catalog: Obj;
  selected: string | undefined;
  onSelect: (id: string) => void;
  save: (ops: object[], label: string) => Promise<void>;
}) {
  const items = (Array.isArray(catalog[list]) ? catalog[list] : []).filter(isObject) as Obj[];
  const content = useContent();
  const missing = useMissing();
  const currency = typeof catalog.currency === "string" ? catalog.currency : "USD";
  const index = Math.max(
    0,
    items.findIndex((p) => p.id === selected),
  );
  const current = items[index];
  const kind = KIND[list];
  const [query, setQuery] = useState("");
  const triggers = (Array.isArray(catalog.triggers) ? catalog.triggers : []).filter(
    isObject,
  ) as Obj[];
  const uses = (id: unknown) =>
    content?.find((i) => i.ref === `${kind}:${String(id)}`)?.codeUses ?? 0;
  const unknown = (missing?.missing ?? []).filter((m) => m.kind === kind);
  const offers = new Set(
    [
      ...(Array.isArray(catalog.products) ? catalog.products : []),
      ...(Array.isArray(catalog.placements) ? catalog.placements : []),
    ]
      .filter(isObject)
      .map((p) => p.id),
  );

  const add = () => {
    let n = items.length + 1;
    while (items.some((p) => p.id === `new_${kind}_${n}`)) n += 1;
    const id = `new_${kind}_${n}`;
    const fresh: Obj =
      list === "products"
        ? {
            id,
            name: "New product",
            type: "consumable",
            price: { tier: 1, usd: 0.99 },
            contents: [],
          }
        : list === "placements"
          ? { id, type: "rewarded", cap: { perDay: 5 }, cooldown: 300 }
          : { id, offer: "", when: "", priority: 0 };
    void save([{ op: "add", path: `/${list}/-`, value: fresh }], `Add ${id}`).then(() =>
      onSelect(id),
    );
  };

  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (p) => !q || `${String(p.id)} ${String(p.name ?? "")}`.toLowerCase().includes(q),
  );
  const groups = new Map<string, Obj[]>();
  for (const p of shown) {
    const g = list === "triggers" ? "" : String(p.type ?? "other");
    groups.set(g, [...(groups.get(g) ?? []), p]);
  }
  const shownBy = triggers.filter((t) => current && t.offer === current.id);

  return (
    <div className="flex min-h-0 flex-1">
      <Resizable
        as="aside"
        id="monetization.list"
        edge="right"
        size={300}
        min={240}
        max={480}
        className="flex min-h-0 flex-col border-r border-line"
      >
        <div className="flex items-center gap-1.5 p-2">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={`Filter ${list === "placements" ? "ads" : list}`}
            className="min-w-0 flex-1"
          />
          <Button size="sm" variant="primary" icon={Plus} onClick={add}>
            New
          </Button>
        </div>
        {unknown.length && list !== "triggers" ? (
          <div className="mx-2 mb-1 flex items-start gap-2 rounded-[var(--radius-control)] bg-[color-mix(in_srgb,var(--bad)_8%,transparent)] p-2.5 text-xs">
            <CircleAlert className="mt-px size-3.5 shrink-0 text-bad" />
            <span className="text-muted">
              Code asks for {kind}s the catalog doesn't have:{" "}
              {unknown.map((m) => (
                <code
                  key={m.ref}
                  className="mr-1 font-mono text-fg"
                  title={m.uses.map((u) => `${u.path}:${u.line ?? ""}`).join("\n")}
                >
                  {m.id}
                </code>
              ))}
              . Add them here (never only in code).
            </span>
          </div>
        ) : null}
        <div className="grid min-h-0 flex-1 content-start gap-0.5 overflow-auto px-2 pb-2">
          {items.length === 0 ? (
            <EmptyState
              art="coin"
              title={`No ${list === "placements" ? "ad placements" : list} yet`}
              compact
            >
              Press New to add one.
            </EmptyState>
          ) : shown.length === 0 ? (
            <p className="p-2 text-sm text-faint">Nothing matches. Clear the filter.</p>
          ) : null}
          {[...groups].map(([group, rows]) => (
            <div key={group} className="grid gap-0.5">
              {group ? (
                <div className="px-1 pt-2 pb-1 text-2xs font-semibold tracking-wide text-faint uppercase">
                  {GROUP_LABEL[group] ?? group}
                </div>
              ) : null}
              {rows.map((p) => {
                const Icon = itemIcon(list, p);
                const n = uses(p.id);
                return (
                  <button
                    key={String(p.id)}
                    type="button"
                    aria-current={p === current || undefined}
                    onClick={() => onSelect(String(p.id))}
                    {...(list !== "triggers"
                      ? dragRef(`${KIND[list]}:${String(p.id)}`, String(p.name ?? p.id))
                      : {})}
                    className={cn(
                      "grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-surface",
                      p === current &&
                        "bg-selected outline -outline-offset-1 outline-accent/25 hover:bg-selected-2",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-8 place-items-center rounded-[var(--radius-card)] bg-surface-2",
                        p === current ? "text-accent" : "text-muted",
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    <span className="grid min-w-0">
                      <span className="truncate text-sm font-medium text-fg">
                        {String(p.name ?? p.id)}
                      </span>
                      <span className="truncate font-mono text-2xs text-faint">
                        {String(p.id)} · {summary(list, p, currency, offers)}
                      </span>
                    </span>
                    {list !== "triggers" ? (
                      <Badge tone={n === 0 ? "warn" : "neutral"}>
                        {n === 0 ? "0 uses" : plural(n, "use")}
                      </Badge>
                    ) : !offers.has(p.offer) ? (
                      <Badge tone="bad">unknown offer</Badge>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </Resizable>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto px-7 py-5">
        {current ? (
          <div className="grid max-w-[760px] gap-4">
            <div className="flex items-start gap-3">
              <div className="grid min-w-0 gap-0.5">
                <h2 className="truncate text-lg font-semibold tracking-[-0.01em]">
                  {String(current.name ?? current.id)}
                </h2>
                {typeof current.description === "string" ? (
                  <span className="text-xs text-faint">{current.description}</span>
                ) : null}
              </div>
              <Button
                size="sm"
                variant="ghost"
                icon={Trash2}
                className="ml-auto text-bad hover:text-bad"
                onClick={async () => {
                  const name = String(current.name ?? current.id);
                  if (!(await confirmDelete({ title: `Remove ${name}?`, action: "Remove" })))
                    return;
                  void save(
                    [{ op: "remove", path: `/${list}/${index}` }],
                    `Remove ${String(current.id)}`,
                  );
                }}
              >
                Delete
              </Button>
            </div>
            <FormPane
              key={String(current.id)}
              heading={KIND[list] === "placement" ? "Ad placement" : capital(KIND[list])}
              schema={DEFS[list]}
              root={ROOT}
              value={current as Json}
              pointer={`/${list}/${index}`}
              save={save}
            />
            {list !== "triggers" ? (
              <Card className="overflow-hidden">
                <CardHead title="Shown by" />
                <div className="flex flex-wrap gap-1.5 p-3.5">
                  {shownBy.length === 0 ? (
                    <span className="text-sm text-faint">No trigger offers it.</span>
                  ) : (
                    shownBy.map((t) => (
                      <span
                        key={String(t.id)}
                        className="inline-flex h-[22px] items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--iris)_14%,transparent)] px-2.5 font-mono text-2xs text-iris-2"
                      >
                        <Zap className="size-3" />
                        trigger: {String(t.id)}
                      </span>
                    ))
                  )}
                </div>
              </Card>
            ) : null}
            {list !== "triggers" ? (
              <Card className="overflow-hidden">
                <CardHead title="Where it shows" description="found in screens and code" />
                <div className="p-2">
                  <Usages
                    refName={`${kind}:${String(current.id)}`}
                    empty="Nothing uses it yet: the game never shows it."
                  />
                </div>
              </Card>
            ) : null}
          </div>
        ) : null}
      </div>
      {list !== "triggers" ? (
        <Resizable
          as="aside"
          id="monetization.preview"
          edge="left"
          size={360}
          min={280}
          max={560}
          className="flex min-h-0 flex-col border-l border-line"
        >
          {current && typeof current.screen === "string" ? (
            <StoreScreen key={current.screen} screen={current.screen} />
          ) : (
            <>
              <PanelHead title="Store screen" />
              <p className="p-4 text-sm text-faint">
                {current
                  ? "This one names no screen; give it a screen to see it here."
                  : "Pick one on the left."}
              </p>
            </>
          )}
        </Resizable>
      ) : null}
    </div>
  );
}

const GROUP_LABEL: Record<string, string> = {
  consumable: "Packs",
  "non-consumable": "Unlocks",
  subscription: "Subscriptions",
  rewarded: "Rewarded",
  interstitial: "Interstitial",
  banner: "Banner",
};

function itemIcon(list: ListKey, p: Obj) {
  if (list === "triggers") return Zap;
  if (list === "placements") return ImagePlay;
  if (p.type === "subscription") return Star;
  if (p.type === "non-consumable") return Crown;
  return Gem;
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function summary(list: ListKey, p: Obj, currency: string, offers: Set<unknown>): string {
  if (list === "products") {
    const price =
      isObject(p.price) && typeof p.price.usd === "number"
        ? formatValue(p.price.usd, "money", currency)
        : "no price";
    const contents = Array.isArray(p.contents)
      ? p.contents
          .filter(isObject)
          .map((c) => `${String(c.amount)} ${String(c.item)}`)
          .join(", ")
      : "";
    const limit = isObject(p.limit)
      ? ` · ${Object.entries(p.limit)
          .map(([k, v]) => `${String(v)} ${k}`)
          .join(", ")}`
      : "";
    return `${price}${contents ? ` · ${contents}` : ""}${limit}`;
  }
  if (list === "placements") {
    const reward = isObject(p.reward)
      ? `${String(p.reward.amount)} ${String(p.reward.item)}`
      : "no reward";
    const cap = isObject(p.cap)
      ? ` · ${Object.entries(p.cap)
          .map(([k, v]) => `${String(v)} ${k}`)
          .join(", ")}`
      : "";
    return `${reward}${cap}${typeof p.screen === "string" ? ` · on ${p.screen}` : ""}`;
  }
  const when = typeof p.when === "string" ? p.when : JSON.stringify(p.when ?? "");
  return `${offers.has(p.offer) ? String(p.offer) : `${String(p.offer || "no offer")}?`} when ${when}`;
}

/** A schema form over part of the catalog, saved as a patch (one undo step). */
function FormPane({
  title,
  heading,
  description,
  schema,
  root,
  value,
  pointer,
  save,
}: {
  title?: string;
  /** The card's head (a list item's form). */
  heading?: string;
  description?: string;
  schema: JsonSchema;
  root: unknown;
  value: Json;
  pointer: string;
  save: (ops: object[], label: string, draft: Json) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Json>(value);
  const json = JSON.stringify(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new value on disk resets the draft
  useEffect(() => setDraft(value), [json]);
  const dirty = JSON.stringify(draft) !== json;
  const problems = requiredProblems(schema, draft, root);
  const form = (
    <div className="grid gap-3">
      <SchemaForm schema={schema} root={root} value={draft} onChange={setDraft} />
      <div className="flex items-center gap-2">
        {problems.length ? (
          <span className="text-xs text-warn">
            Fill in: {problems.map((p) => p.split(":")[0]?.slice(1)).join(", ")}
          </span>
        ) : null}
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          disabled={!dirty}
          onClick={() => setDraft(value)}
        >
          Reset
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!dirty || problems.length > 0}
          onClick={() =>
            void save(patchOps(value, draft, pointer), `Edit ${pointer.slice(1)}`, draft)
          }
        >
          Save
        </Button>
      </div>
    </div>
  );
  if (!title)
    return (
      <Card className="overflow-hidden">
        {heading ? <CardHead title={heading} /> : null}
        <div className="p-3.5">{form}</div>
      </Card>
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto px-7 py-5">
      <div className="grid max-w-[760px] gap-4">
        <div className="grid gap-0.5">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">{title}</h2>
          {description ? <p className="text-xs text-faint">{description}</p> : null}
        </div>
        <Card className="p-3.5">{form}</Card>
      </div>
    </div>
  );
}

/** The product's store screen, rendered by the UI runtime (the UI gallery's tiles). */
function StoreScreen({ screen }: { screen: string }) {
  const project = useProject();
  const navigate = useApp((s) => s.navigate);
  const layouts = useItems("ui");
  const layout = useMemo(() => (layouts ?? []).filter((l) => l.id === screen), [layouts, screen]);
  const data = useTileData(layout);
  const device = project?.devices[0];
  const states = Object.keys(data.states[screen] ?? {});
  const [state, setState] = useState<string | undefined>(undefined);
  const shown = state && states.includes(state) ? state : (states[0] ?? "default");
  return (
    <>
      <PanelHead
        title="Store screen"
        actions={
          <IconButton
            icon={ExternalLink}
            size="sm"
            label="Open in Play"
            onClick={() => navigate("play", ["scene", `ui:${screen}`], { bottom: "screens" })}
          />
        }
      >
        {states.length > 1 ? (
          <Segmented
            size="sm"
            label="State"
            value={shown}
            onChange={setState}
            options={states.map((st) => ({ value: st, label: st }))}
            className="ml-auto"
          />
        ) : null}
      </PanelHead>
      <div className="grid min-h-0 flex-1 content-start justify-items-center gap-3 overflow-auto bg-bg-2 px-4 py-5">
        {layout.length === 0 ? (
          <p className="text-sm text-bad">There is no screen {screen}.</p>
        ) : device ? (
          <TileImage id={screen} state={shown} device={device} data={data} height={460} />
        ) : null}
        <span className="text-center text-2xs text-faint">
          Rendered from <span className="font-mono">ui:{screen}</span> with the catalog
          {device ? ` on ${device.name}` : ""}
        </span>
      </div>
    </>
  );
}

/** Game-specific fields under `extra`, edited with the game's own schema. */
function ExtraTab({
  path,
  catalog,
  save,
}: {
  path: string;
  catalog: Obj;
  save: (ops: object[], label: string) => Promise<void>;
}) {
  const projectId = useProjectId();
  const schema = useJsonFile<JsonSchema>(projectId ? path : null);
  const name =
    path
      .split("/")
      .pop()
      ?.replace(/\.schema\.json$|\.json$/, "") ?? "";
  const pointer = name === "extra" ? "/extra" : `/extra/${name}`;
  const value = (getPointer(catalog, pointer) ?? (name === "extra" ? {} : undefined)) as
    | Json
    | undefined;
  if (schema.loading) return <Skeleton lines={4} className="p-8" />;
  if (!schema.data) {
    return (
      <EmptyState art="coin" title="This schema can't be read" compact>
        {schema.error ?? path}
      </EmptyState>
    );
  }
  const ensure =
    !isObject(catalog.extra) && name !== "extra" ? [{ op: "add", path: "/extra", value: {} }] : [];
  return (
    <FormPane
      title={typeof schema.data.title === "string" ? schema.data.title : extraName(path)}
      description={`${typeof schema.data.description === "string" ? `${schema.data.description} ` : ""}Stored under ${pointer} in the catalog; schema: ${path}.`}
      schema={schema.data}
      root={schema.data}
      value={(value ?? {}) as Json}
      pointer={pointer}
      save={(ops, label, draft) =>
        save(
          value === undefined ? [...ensure, { op: "add", path: pointer, value: draft }] : ops,
          label,
        )
      }
    />
  );
}

function ViewTab({ section, id }: { section: RunSection; id: string }) {
  const entry = section.views.find((v) => v.id === id);
  if (entry?.page) return <CustomPage section={section} path={entry.path} />;
  if (!entry?.spec) return null;
  return <ViewPage section={section} view={entry.spec} />;
}
