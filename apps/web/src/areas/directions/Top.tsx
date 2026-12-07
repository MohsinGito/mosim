import type { ReactNode, Ref } from "react";
import { toast } from "sonner";
import { diskPath } from "@/data/attach";
import { rpc } from "@/data/core";
import { useDirection, useProject, useProjectId } from "@/data/project";
import { showInDock } from "@/dock/ask";
import { AreaHeader, type ResolveFile } from "@/kit";
import { Wand2 } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { uploadBrought } from "../game/start/upload";
import { AskBox, type AskBoxHandle, type Sent } from "../shared/AskBox";
import { OpenTabs } from "../shared/OpenTabs";
import { lastHome, tabKey, useDirectionsTabs } from "./tabs";

/**
 * Directions' top row, the same everywhere in it: Home, then a tab for each recipe opened from it;
 * the open tab's own controls on the right (a recipe's effort and its one button).
 */
export function DirectionsTop({ actions }: { actions?: ReactNode }) {
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const project = useProjectId();
  const direction = useDirection();
  const tabs = useDirectionsTabs((s) => (project ? s.open[project] : undefined)) ?? [];
  const open = tabKey(path);
  const label = (key: string) => {
    const id = key.slice("recipe:".length);
    return direction?.recipes.find((r) => r.info.key === id)?.info.recipe.name ?? id;
  };
  const close = (key: string) => {
    if (!project) return;
    const i = tabs.findIndex((t) => t.key === key);
    useDirectionsTabs.getState().remove(project, key);
    if (key !== open) return;
    const next = tabs[i + 1] ?? tabs[i - 1];
    navigate("directions", next && next.key !== key ? next.path : lastHome.path);
  };

  return (
    <AreaHeader
      tabs={
        <OpenTabs
          label="Directions tabs"
          home={open === undefined}
          onHome={() => navigate("directions", lastHome.path)}
          tabs={tabs.map((t) => ({
            key: t.key,
            label: label(t.key),
            title: label(t.key),
            icon: Wand2,
            on: t.key === open,
            onClick: () => navigate("directions", t.path),
            onClose: () => close(t.key),
          }))}
        />
      }
      actions={actions}
    />
  );
}

/**
 * Mosim's ask box at the bottom of Design and Directions: a clip, a picture or a file, a link, or a
 * thought. A fresh session sorts it into the right direction (or Design's docs) and asks when it
 * can't tell. The placeholder says what fits where it sits.
 */
export function BringBar({ placeholder }: { placeholder: string }) {
  const project = useProjectId();
  const root = useProject()?.root?.replace(/[/\\]+$/, "");
  // On disk (desktop) a file goes in by its path; in a browser it streams into the game folder.
  const resolveFile: ResolveFile = (file, folder) => {
    const path = diskPath(file);
    if (path) return path;
    if (folder || !project) {
      toast.info(`${file.name}: folders can be dropped in the desktop app.`);
      return null;
    }
    return uploadBrought(project, file, () => {}).catch((e: Error) => {
      toast.error(`${file.name}: ${e.message}`);
      return null;
    });
  };
  const bring = async ({ words, paths }: Sent) => {
    if (!project || (!words && paths.length === 0)) return;
    // Files inside the game are kept by their path in it.
    const files = paths.map((p) =>
      root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p,
    );
    const record = await rpc("design.bring", {
      project,
      ...(words ? { words } : {}),
      files,
    });
    showInDock(project, `session:${record.id}`, record);
  };
  return <AskBar placeholder={placeholder} resolveFile={resolveFile} onSend={bring} />;
}

/** The ask box docked at the bottom of a page, centred like a board's. */
export function AskBar(props: {
  placeholder: string;
  onSend: (sent: Sent) => Promise<unknown> | undefined;
  resolveFile?: ResolveFile;
  boxRef?: Ref<AskBoxHandle>;
}) {
  return (
    <div className="flex justify-center px-7 pt-2 pb-4">
      <AskBox
        ref={props.boxRef}
        className="w-full max-w-[640px]"
        placeholder={props.placeholder}
        onSend={props.onSend}
        {...(props.resolveFile ? { resolveFile: props.resolveFile } : {})}
      />
    </div>
  );
}
