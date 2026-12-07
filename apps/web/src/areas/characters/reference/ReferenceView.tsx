import { useMemo } from "react";
import { useProjectId } from "@/data/project";
import type { ReferenceRig } from "@/generated/ReferenceRig";
import { Badge, EmptyState, Skeleton } from "@/kit";
import { fileUrl } from "@/lib/core";
import { ImportedRigPlayer } from "../imported/ImportedRigPlayer";
import { type ImportedRigSource, useImportedRig } from "../imported/load";

/**
 * A decoded reference rig, played by Mosim's own runtime (doc 19, Reference demo). Study only:
 * files are read from `.mosim/reference/` and never copied into the game.
 */
export function ReferenceView({ reference }: { reference: ReferenceRig }) {
  const project = useProjectId();
  const source = useMemo<ImportedRigSource | null>(
    () =>
      project
        ? {
            key: `ref:${project}:${reference.json}`,
            name: reference.name,
            json: fileUrl(project, reference.json),
            atlas: fileUrl(project, reference.atlas),
            page: (p) => fileUrl(project, `${reference.images}/${p}`),
          }
        : null,
    [project, reference],
  );
  const { loaded, error } = useImportedRig(source);

  if (error) {
    return (
      <EmptyState art="figure" title="Couldn't read this rig" compact>
        {error}. Re-run the reference's Spine export, then reopen it.
      </EmptyState>
    );
  }
  if (!loaded || !source) {
    return (
      <div className="grid flex-1 place-items-center p-10 text-sm text-muted">
        <div className="grid w-72 gap-2 text-center">
          Reading {reference.name} ({Math.round(reference.bytes / 1_000_000)} MB)…
          <Skeleton lines={3} />
        </div>
      </div>
    );
  }
  return (
    <ImportedRigPlayer
      key={source.key}
      source={source}
      loaded={loaded}
      badge={<Badge tone="warn">Study only · not in your game</Badge>}
    />
  );
}
