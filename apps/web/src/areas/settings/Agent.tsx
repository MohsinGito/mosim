import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import type { GenProvider } from "@/generated/GenProvider";
import type { HarnessInfo } from "@/generated/HarnessInfo";
import type { KeyInfo } from "@/generated/KeyInfo";
import type { Media } from "@/generated/Media";
import type { MediaPick } from "@/generated/MediaPick";
import type { MediaWay } from "@/generated/MediaWay";
import type { Role } from "@/generated/Role";
import { Badge, Button, Card, Dialog, HarnessLogo, Input, Segmented, Select } from "@/kit";
import { Trash2 } from "@/kit/icons";
import { TextCommit, useSettings } from "./common";

const ROLES: { role: Role; title: string }[] = [
  { role: "coding", title: "Coding" },
  { role: "art", title: "Art" },
];

const MEDIA: { job: keyof Media; title: string; kinds: string[]; role: Role }[] = [
  { job: "image", title: "Image edits", kinds: ["image"], role: "art" },
  { job: "video", title: "Video", kinds: ["video"], role: "coding" },
  { job: "sound", title: "Sound", kinds: ["sfx", "music", "voice"], role: "coding" },
];

const WAYS: { value: MediaWay; label: string; hint: string }[] = [
  { value: "agent", label: "Agent", hint: "An agent makes it with its own tools" },
  { value: "direct", label: "Direct", hint: "Mosim calls the service with your key" },
];

/** One job: its name, Agent or Direct, who does it, the model, and one status or button. */
function JobRow({
  title,
  ways,
  who,
  model,
  end,
}: {
  title: string;
  ways?: React.ReactNode;
  who: React.ReactNode;
  model?: React.ReactNode;
  end?: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[7rem_9rem_11rem_minmax(0,1fr)_7rem] items-center gap-3 px-4 py-3">
      <span className="font-medium text-fg">{title}</span>
      <div>{ways}</div>
      <div className="min-w-0">{who}</div>
      <div className="min-w-0">{model}</div>
      <div className="flex justify-end">{end}</div>
    </div>
  );
}

/** Settings · Agent: who does each job, an agent or Mosim calling a service with your key. */
export function Agent() {
  const [settings, save] = useSettings();
  const harnesses = useRpc("harness.list", {});
  const providers = useRpc("gen.providers", {});
  const keys = useRpc("keys.state", {});
  const [keyFor, setKeyFor] = useState<GenProvider | null>(null);
  if (!settings) return null;
  const list = harnesses.data ?? [];
  const keyOf = (name: string) => keys.data?.keys.find((k) => k.name === name);
  const agentRow = (
    title: string,
    harnessList: HarnessInfo[],
    id: string,
    onPick: (id: string) => void,
    ways?: React.ReactNode,
  ) => {
    const picked = harnessList.find((h) => h.id === id) ?? harnessList[0];
    return (
      <JobRow
        key={title}
        title={title}
        ways={ways}
        who={
          picked ? (
            <Select
              size="sm"
              label={`${title} agent`}
              value={picked.id}
              onChange={onPick}
              options={harnessList.map((h) => ({ value: h.id, label: h.label }))}
              display={
                <span className="flex items-center gap-2">
                  <HarnessLogo harness={picked.id} size={13} />
                  {picked.label}
                </span>
              }
              className="w-full"
            />
          ) : null
        }
        model={
          picked && !picked.available ? (
            <PathInput
              info={picked}
              saved={settings.harnessPaths[picked.id]}
              onSave={(path) => {
                const harnessPaths = { ...settings.harnessPaths };
                if (path) harnessPaths[picked.id] = path;
                else delete harnessPaths[picked.id];
                void save({ harnessPaths });
              }}
            />
          ) : null
        }
        end={
          picked?.available ? (
            <Badge tone="ok">Ready</Badge>
          ) : picked ? (
            <Badge tone="warn">Not installed</Badge>
          ) : null
        }
      />
    );
  };
  return (
    <>
      <Card className="grid divide-y divide-line">
        {ROLES.map(({ role, title }) =>
          agentRow(
            title,
            list.filter((h) => h.roles.includes(role)),
            settings.agents[role],
            (v) => void save({ agents: { ...settings.agents, [role]: v } }),
          ),
        )}
        {MEDIA.map((m) => {
          const pick = settings.media[m.job];
          const set = (patch: Partial<MediaPick>) =>
            void save({ media: { ...settings.media, [m.job]: { ...pick, ...patch } } });
          const ways = (
            <Segmented
              size="sm"
              label={`${m.title}: who makes it`}
              value={pick.way}
              onChange={(way) => set({ way })}
              options={WAYS}
              className="w-full"
            />
          );
          if (pick.way === "agent") {
            return agentRow(
              m.title,
              list.filter((h) => h.roles.includes(m.role)),
              pick.agent,
              (agent) => set({ agent }),
              ways,
            );
          }
          const made = (providers.data ?? []).filter((p) =>
            p.kinds.some((k) => m.kinds.includes(k)),
          );
          const p = made.find((x) => x.id === pick.provider) ?? made[0];
          const hasKey = p ? keyOf(p.key)?.set : false;
          return (
            <JobRow
              key={m.job}
              title={m.title}
              ways={ways}
              who={
                p ? (
                  <Select
                    size="sm"
                    label={`${m.title} service`}
                    value={p.id}
                    onChange={(provider) => set({ provider, model: "" })}
                    options={made.map((x) => ({ value: x.id, label: x.label }))}
                    className="w-full"
                  />
                ) : null
              }
              model={
                p ? (
                  <ModelPick
                    key={p.id}
                    provider={p}
                    kind={m.kinds[0] ?? m.job}
                    model={pick.provider === p.id ? pick.model : ""}
                    onPick={(model) => set({ provider: p.id, model })}
                  />
                ) : null
              }
              end={
                p ? (
                  <Button
                    size="sm"
                    variant={hasKey ? "ghost" : "primary"}
                    onClick={() => setKeyFor(p)}
                  >
                    {hasKey ? "Change key" : "Add key"}
                  </Button>
                ) : null
              }
            />
          );
        })}
      </Card>
      <KeyDialog
        provider={keyFor}
        info={keyFor ? keyOf(keyFor.key) : undefined}
        onClose={() => setKeyFor(null)}
        onSaved={() => void keys.refetch()}
      />
    </>
  );
}

/** The model a service uses: a dropdown of what its service lists live (OpenRouter's video
 * models), else a typed name with the default as its placeholder. */
function ModelPick({
  provider: p,
  kind,
  model,
  onPick,
}: {
  provider: GenProvider;
  kind: string;
  model: string;
  onPick: (model: string) => void;
}) {
  const listed = useRpc(
    "gen.models",
    { provider: p.id, kind },
    { staleTime: 10 * 60_000, retry: false },
  );
  const fallback = p.defaultModels[kind] ?? "";
  const models = listed.data ?? [];
  if (listed.isLoading) return <span className="text-xs text-faint">Loading models…</span>;
  if (models.length > 0) {
    const value = model || fallback;
    const options = models.map((m) => ({ value: m.id, label: m.name }));
    if (value && !models.some((m) => m.id === value)) options.unshift({ value, label: value });
    return (
      <Select
        size="sm"
        label="Model"
        value={value || (options[0]?.value ?? "")}
        onChange={onPick}
        options={options}
        className="w-full max-w-72"
      />
    );
  }
  if (!fallback) return null;
  return (
    <TextCommit
      value={model}
      placeholder={fallback}
      className="w-full max-w-72"
      onCommit={(m) => onPick(m.trim())}
    />
  );
}

/** Adds, replaces or removes a service's key; the value never comes back. */
function KeyDialog({
  provider: p,
  info,
  onClose,
  onSaved,
}: {
  provider: GenProvider | null;
  info: KeyInfo | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState("");
  const set = async (v: string) => {
    if (!p) return;
    try {
      await rpc("keys.set", { name: p.key, value: v });
      onSaved();
      toast.success(v ? `${p.label} key saved` : `${p.label} key removed`);
      setValue("");
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Dialog
      open={p !== null}
      onOpenChange={(o) => {
        if (!o) {
          setValue("");
          onClose();
        }
      }}
      title={`${p?.label ?? ""} key`}
      description="Kept in your keychain. Never shown again."
      className="w-[min(420px,92vw)]"
      footer={
        <div className="flex w-full items-center gap-2">
          {info?.set ? (
            <Button variant="ghost" icon={Trash2} onClick={() => void set("")}>
              Remove
            </Button>
          ) : null}
          <Button
            variant="primary"
            className="ml-auto"
            disabled={!value.trim()}
            onClick={() => void set(value.trim())}
          >
            Save
          </Button>
        </div>
      }
    >
      <div className="p-4">
        <Input
          autoFocus
          type="password"
          mono
          value={value}
          placeholder={info?.set ? "Paste a new key" : "Paste key"}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && value.trim()) void set(value.trim());
          }}
        />
      </div>
    </Dialog>
  );
}

/** Where an agent that wasn't found lives (remembered in Settings). */
function PathInput({
  info: h,
  saved,
  onSave,
}: {
  info: HarnessInfo;
  saved: string | undefined;
  onSave: (path: string | null) => void;
}) {
  return (
    <TextCommit
      mono
      value={saved ?? ""}
      placeholder={`Path to ${h.binary}`}
      className="w-full max-w-72"
      onCommit={(v) => onSave(v.trim() || null)}
    />
  );
}
