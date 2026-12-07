import { type AudioData, useAudio } from "./data";
import { setBus } from "./model";
import { RangeField } from "./parts";

/** The mix with its own audio data (Play's inspector). */
export function MixerPanel() {
  return <Mixer data={useAudio()} />;
}

/** The mix, in Play's inspector: one volume per bus, master first. */
export function Mixer({ data }: { data: AudioData }) {
  const buses = [
    ...data.busList.filter(([n]) => n === "master"),
    ...data.busList.filter(([n]) => n !== "master"),
  ];
  return (
    <div className="flex flex-col gap-3 px-3 py-2">
      {buses.length === 0 ? (
        <p className="text-xs text-faint">No buses yet. Ask the dock to add music, sfx and ui.</p>
      ) : (
        buses.map(([name, bus]) => (
          <div key={name} className="grid gap-1">
            <span className="text-xs text-fg">{name === "master" ? "Everything" : name}</span>
            <RangeField
              bare
              label={`${name} volume`}
              value={bus.volume}
              min={0}
              max={1}
              step={0.01}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v, g) =>
                void data.buses.patch(setBus(name, "volume", v), `${name} volume`, g)
              }
            />
          </div>
        ))
      )}
    </div>
  );
}
