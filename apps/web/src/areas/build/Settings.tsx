import targetSchema from "@mosim/runtime/schemas/build-target.schema.json";
import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { Target } from "@/generated/Target";
import { Button, Card, Dialog, Section } from "@/kit";
import { Trash2 } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { draftKey, useBuildPrefs } from "@/stores/build";
import type { Json, JsonSchema } from "../run/model";
import { SchemaForm } from "../run/SchemaForm";
import { AgentFilled } from "./Agents";
import { stillAgentFilled } from "./model";

const ROOT = targetSchema as unknown as JsonSchema;
/** Identity without the build number: Mosim writes it, the form only shows it. */
const IDENTITY: JsonSchema = (() => {
  const { build: _build, ...properties } = targetSchema.$defs.identity.properties;
  return { ...targetSchema.$defs.identity, properties } as unknown as JsonSchema;
})();
const SETTINGS_SCHEMA: Partial<Record<Target["platform"], JsonSchema>> = {
  web: { $ref: "#/$defs/webSettings" },
  android: { $ref: "#/$defs/androidSettings" },
  ios: { $ref: "#/$defs/iosSettings" },
  macos: { $ref: "#/$defs/desktopSettings" },
  windows: { $ref: "#/$defs/desktopSettings" },
  linux: { $ref: "#/$defs/desktopSettings" },
};

/** The signing fields each platform uses (the rest of `signing` is kept as it is). */
const SIGNING_FIELDS: Partial<Record<Target["platform"], string[]>> = {
  ios: ["team"],
  macos: ["identity", "notaryProfile"],
  windows: ["certificate"],
};

function signingSchema(platform: Target["platform"]): JsonSchema | null {
  const fields = SIGNING_FIELDS[platform];
  if (!fields) return null;
  const all = targetSchema.$defs.signing.properties as Record<string, unknown>;
  const properties = Object.fromEntries(fields.map((f) => [f, all[f]]));
  return { type: "object", properties } as unknown as JsonSchema;
}

const DESKTOP = new Set<Target["platform"]>(["macos", "windows", "linux"]);
const SHELL: JsonSchema = {
  type: "object",
  properties: {
    wrapper: {
      enum: ["electron", "tauri"],
      title: "Shell",
      description:
        "Electron: the same Chromium everywhere (default, Steam-friendly). Tauri: the OS's own webview, a much smaller app; needs Rust.",
    },
  },
} as unknown as JsonSchema;

/**
 * A target's settings as forms from the target schema: identity, the platform's settings and the
 * size budget. The build number is Mosim's and isn't edited here.
 */
export function TargetSettings({ target }: { target: Target }) {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  // Unsaved edits live in the Build store, so switching platform or target doesn't lose them.
  const key = draftKey(projectId, target.id);
  const draft = useBuildPrefs((s) => s.drafts[key]) ?? target;
  const keep = useBuildPrefs((s) => s.setDraft);
  const setDraft = (next: Target | ((d: Target) => Target)) => {
    const value = typeof next === "function" ? next(draft) : next;
    keep(key, JSON.stringify(value) === JSON.stringify(target) ? null : value);
  };
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(target);
  const settingsSchema = SETTINGS_SCHEMA[target.platform];
  const signing = signingSchema(target.platform);

  const save = async () => {
    if (!projectId) return;
    setSaving(true);
    try {
      // A field the user changed is theirs now: it loses its agent mark.
      const agentFilled = stillAgentFilled(target, draft);
      await rpc("build.target.save", { project: projectId, target: { ...draft, agentFilled } });
      keep(key, null);
      toast.success("Saved");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!projectId) return;
    try {
      await rpc("build.target.delete", { project: projectId, target: target.id });
      keep(key, null);
      toast.success(`Removed ${target.id}`);
      navigate("build", []);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const { build: _build, ...identity } = draft.identity;

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="grid max-w-[760px] gap-6 p-5">
        <AgentFilled fields={stillAgentFilled(target, draft)} />
        <Section
          title="Identity"
          description="What players see. The build number goes up by itself."
        >
          <Card className="p-4">
            <SchemaForm
              schema={IDENTITY}
              root={ROOT}
              value={identity as Json}
              onChange={(v) =>
                setDraft((d) => ({
                  ...d,
                  identity: { ...(v as unknown as Target["identity"]), build: d.identity.build },
                }))
              }
            />
          </Card>
        </Section>
        {settingsSchema ? (
          <Section title="Build" description="How Mosim builds and packages the game.">
            <Card className="grid gap-4 p-4">
              {DESKTOP.has(target.platform) ? (
                <SchemaForm
                  schema={SHELL}
                  root={ROOT}
                  value={{ wrapper: draft.wrapper ?? "electron" }}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      wrapper: ((v as { wrapper?: string }).wrapper ?? "electron") as string,
                    }))
                  }
                />
              ) : null}
              <SchemaForm
                schema={settingsSchema}
                root={ROOT}
                value={draft.settings as Json}
                onChange={(v) => setDraft((d) => ({ ...d, settings: v as Target["settings"] }))}
              />
            </Card>
          </Section>
        ) : null}
        {signing ? (
          <Section
            title="Signing"
            description="Only you change this: agents never do. Keys and passwords stay in the keychain."
          >
            <Card className="p-4">
              <SchemaForm
                schema={signing}
                root={ROOT}
                value={draft.signing as Json}
                onChange={(v) =>
                  setDraft((d) => {
                    // Empty fields are removed, not saved as "".
                    const next: Record<string, string> = { ...d.signing };
                    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
                      if (typeof val === "string" && val.trim() !== "") next[k] = val;
                      else delete next[k];
                    }
                    return { ...d, signing: next };
                  })
                }
              />
            </Card>
          </Section>
        ) : null}
        <Section
          title="Size budget"
          description="A build over budget fails its checks, with the biggest files listed."
        >
          <Card className="p-4">
            <SchemaForm
              schema={{ $ref: "#/$defs/budget" }}
              root={ROOT}
              value={draft.budget as Json}
              onChange={(v) => setDraft((d) => ({ ...d, budget: v as Target["budget"] }))}
            />
          </Card>
        </Section>
        <div className="sticky bottom-0 flex items-center gap-2 border-t border-line bg-bg py-3">
          <Button variant="ghost" icon={Trash2} onClick={() => setDeleting(true)}>
            Remove target
          </Button>
          <span className="ml-auto text-xs text-faint">
            <span className="font-mono">.mosim/build/targets/{target.id}.target.json</span>
          </span>
          <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(target)}>
            Reset
          </Button>
          <Button variant="primary" disabled={!dirty} loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </div>
      <Dialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Remove ${target.id}?`}
        description="Deletes the target file. Its past builds stay in .mosim/local/build/ until you delete them."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              Keep it
            </Button>
            <Button variant="danger" icon={Trash2} onClick={() => void remove()}>
              Remove
            </Button>
          </>
        }
      >
        <span />
      </Dialog>
    </div>
  );
}
