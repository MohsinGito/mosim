import { applyClip, drawList, fromSpineJson, parseAtlas, Rig } from "@mosim/runtime/rig";
import { useProjectId } from "@/data/project";
import type { ReferenceRig } from "@/generated/ReferenceRig";
import { fileUrl } from "@/lib/core";
import { defaultWear } from "../imported/ImportedRigPlayer";
import { pictureOf } from "../rig/thumbs";
import { ThumbImage, useThumb } from "../thumb";

/** A reference rig's still: decoded on first sight, kept in IndexedDB after that. */
export function ReferenceThumb({ rig }: { rig: ReferenceRig }) {
  const project = useProjectId();
  const url = useThumb(
    project ? `ref:${project}:${rig.json}:${rig.bytes}` : null,
    async () => {
      if (!project) return [];
      const [json, atlasText] = await Promise.all([
        fetch(fileUrl(project, rig.json)).then((r) => r.json()),
        fetch(fileUrl(project, rig.atlas)).then((r) => r.text()),
      ]);
      const data = fromSpineJson(json, rig.name);
      const atlas = parseAtlas(atlasText);
      const posed = new Rig(data);
      posed.wear(defaultWear(data));
      posed.pose();
      const clip = data.clip(data.clipNames.find((n) => /idle/i.test(n)) ?? "");
      if (clip) applyClip(posed, clip, 0, { pieces: true });
      posed.update(0, "off");
      return drawList(posed, (img) => atlas.regions.get(img));
    },
    (page) => pictureOf(fileUrl(project ?? "", `${rig.images}/${page}`)),
    true,
  );
  return <ThumbImage url={url} />;
}
