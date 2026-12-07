import { type ReactNode, useEffect } from "react";
import { useDocs, useProjectId } from "@/data/project";
import { AreaHeader } from "@/kit";
import { FileText, LayoutGrid } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { OpenTabs } from "../shared/OpenTabs";
import { routeTabs } from "../shared/routeTabs";
import { Blueprint } from "./Blueprint";
import { DesignBoardView } from "./DesignBoard";
import { DocPage } from "./DocPage";

/** Design's open tabs, per project: a doc (`doc:<id>`) or the game board (`board`). */
const useDesignTabs = routeTabs("mosim.design.open");

/** The tab a route path belongs to; undefined on the home. */
function tabKey(path: readonly string[]): string | undefined {
  const [first, second] = path;
  if (first === "doc" && second) return `doc:${path.slice(1).join("/")}`;
  if (first === "board") return "board";
  return undefined;
}

/** Where the home was last left (a folder, Rules), to come back to it. */
let lastHome: string[] = [];

/**
 * Design (area `design`): what the game is, read from its `docs/`. The home is the Overview
 * (`#/design`), a docs folder (`#/design/<folder>`) or Rules (`#/design/rules`). What opens from
 * it gets its own tab: a doc `#/design/doc/<doc id>`, the game board `#/design/board`.
 */
export default function DesignArea() {
  const path = useApp((s) => s.route.path);
  const project = useProjectId();
  const [first, second] = path;
  const key = tabKey(path);
  const pathKey = path.join("/");
  useEffect(() => {
    const p = pathKey ? pathKey.split("/") : [];
    if (key === undefined) lastHome = p;
    else if (project) useDesignTabs.getState().add(project, { key, path: p });
  }, [project, key, pathKey]);

  if (first === "doc" && second) return <DocPage id={path.slice(1).join("/")} />;
  if (first === "board") return <DesignBoardView />;
  return <Blueprint tab={first} />;
}

/** Design's top row: Home, then a tab for each doc or board opened from it. */
export function DesignTop({ actions }: { actions?: ReactNode }) {
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const project = useProjectId();
  const docs = useDocs();
  const tabs = useDesignTabs((s) => (project ? s.open[project] : undefined)) ?? [];
  const open = tabKey(path);
  const label = (key: string) => {
    if (key === "board") return "The game board";
    const id = key.slice("doc:".length);
    return docs?.find((d) => d.id === id)?.title ?? id;
  };
  const close = (key: string) => {
    if (!project) return;
    const i = tabs.findIndex((t) => t.key === key);
    useDesignTabs.getState().remove(project, key);
    if (key !== open) return;
    const next = tabs[i + 1] ?? tabs[i - 1];
    navigate("design", next && next.key !== key ? next.path : lastHome);
  };
  return (
    <AreaHeader
      tabs={
        <OpenTabs
          label="Design tabs"
          home={open === undefined}
          onHome={() => navigate("design", lastHome)}
          tabs={tabs.map((t) => ({
            key: t.key,
            label: label(t.key),
            title: label(t.key),
            icon: t.key === "board" ? LayoutGrid : FileText,
            on: t.key === open,
            onClick: () => navigate("design", t.path),
            onClose: () => close(t.key),
          }))}
        />
      }
      actions={actions}
    />
  );
}
