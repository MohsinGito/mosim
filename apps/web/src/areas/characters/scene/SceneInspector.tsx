import {
  Button,
  InspectorSection,
  PanelHead,
  PropGrid,
  PropLabel,
  Segmented,
  SliderField,
} from "@/kit";
import { LassoIcon } from "@/kit/icons";

type Reference = "grey" | "colour" | "off";

/**
 * The Scene's right panel, while the Reference (the bottom layer) is picked: how it is shown.
 * Layers have no panel: their tools are on the canvas.
 */
export function SceneInspector({
  reference,
  referenceName,
  referenceUrl,
  fade,
  onReference,
  onFade,
  onCutNew,
}: {
  reference: Reference;
  referenceName: string;
  referenceUrl: string;
  /** How strongly the Reference shows, 0–100. */
  fade: number;
  onReference: (r: Reference) => void;
  onFade: (fade: number) => void;
  /** Cuts a new layer out of the Reference. */
  onCutNew: () => void;
}) {
  return (
    <Panel title="Reference">
      <InspectorSection title="Picture">
        <div className="flex items-center gap-3 px-2.5 pb-2.5">
          <span className="checker grid size-14 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border border-line">
            <img
              src={referenceUrl}
              alt=""
              draggable={false}
              className="max-h-12 max-w-12 object-contain"
            />
          </span>
          <span className="grid min-w-0 text-xs">
            <span className="truncate text-fg capitalize">
              {referenceName.replaceAll("_", " ")}
            </span>
            <span className="text-faint">Changes with the pose tab</span>
          </span>
        </div>
      </InspectorSection>
      <InspectorSection title="Look">
        <PropGrid className="px-2.5 pb-2.5">
          <PropLabel>Show</PropLabel>
          <Segmented
            size="sm"
            label="How the Reference shows"
            value={reference}
            onChange={onReference}
            options={[
              { value: "grey", label: "Grey" },
              { value: "colour", label: "Colour" },
              { value: "off", label: "Hidden" },
            ]}
          />
          <PropLabel>Strength</PropLabel>
          <SliderField label="Strength" value={fade} min={5} max={100} onCommit={onFade} />
        </PropGrid>
        <p className="px-2.5 pb-2.5 text-2xs text-faint">
          Always the bottom layer: tools never change it.
        </p>
      </InspectorSection>
      <InspectorSection title="New layer">
        <div className="px-2.5 pb-2.5">
          <Button size="sm" icon={LassoIcon} className="w-full" onClick={onCutNew}>
            Cut a new layer from it
          </Button>
        </div>
      </InspectorSection>
    </Panel>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-l border-line">
      <PanelHead className="h-10" title={<span className="first-letter:uppercase">{title}</span>} />
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}
