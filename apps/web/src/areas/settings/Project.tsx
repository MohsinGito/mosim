import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProject, useProjectId } from "@/data/project";
import { Badge, Button, Card, EmptyState, Field, Input, Segmented, Switch } from "@/kit";
import { Wand2 } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/stores/preferences";
import { Group, SettingRow } from "./common";

export function ProjectSettings() {
  const project = useProject();
  const projectId = useProjectId();
  const [name, setName] = useState(project?.config.name ?? "");
  const [gate, setGate] = useState(project?.config.gate.join("\n") ?? "");
  const [cmd, setCmd] = useState(project?.config.run.client?.cmd ?? "");
  const [port, setPort] = useState(String(project?.config.run.client?.port ?? ""));
  const [installing, setInstalling] = useState<"mosim" | "game" | null>(null);
  if (!project || !projectId)
    return (
      <EmptyState art="compass" title="No project open">
        Open a game folder (⌘O).
      </EmptyState>
    );
  const install = async (which: "mosim" | "game") => {
    setInstalling(which);
    try {
      const report = await rpc("project.install", {
        project: projectId,
        gameFiles: which === "game",
      });
      const changes =
        report.skills.length + report.instructions.length + (report.permissions ? 1 : 0);
      toast.success(changes ? `Updated ${changes} agent files` : "Agent files are up to date");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setInstalling(null);
    }
  };
  const save = async () => {
    const config = {
      ...project.config,
      name,
      gate: gate
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      run: {
        ...project.config.run,
        ...(cmd ? { client: { cmd, ...(port ? { port: Number(port) } : {}) } } : {}),
      },
    };
    try {
      await rpc("project.config.save", { project: projectId, config });
      toast.success("project.json saved");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <>
      <Group title="project.json" description={project.root}>
        <Card className="grid gap-4 p-4">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="grid grid-cols-[1fr_120px] gap-3">
            <Field label="Dev server command">
              <Input
                mono
                value={cmd}
                onChange={(e) => setCmd(e.target.value)}
                placeholder="npm run dev"
              />
            </Field>
            <Field label="Port">
              <Input mono value={port} onChange={(e) => setPort(e.target.value)} />
            </Field>
          </div>
          <Field
            label="Gate"
            hint="One command per line: typecheck, tests, build. Run in order; the first failure stops it."
          >
            <textarea
              value={gate}
              onChange={(e) => setGate(e.target.value)}
              rows={4}
              className="rounded-[var(--radius-control)] border border-line bg-surface-2 px-2.5 py-2 font-mono text-sm text-fg focus:outline-none"
            />
          </Field>
          <div className="flex items-center gap-2 text-sm text-faint">
            Engine <Badge>{project.config.engine}</Badge> · design {project.config.design.width}×
            {project.config.design.height} · match {project.config.design.match}
            <Button variant="primary" className="ml-auto" onClick={save}>
              Save
            </Button>
          </div>
        </Card>
      </Group>
      <Group
        title="Agent files"
        description="Mosim keeps its section skills in .mosim/ and hands them to its own agents. Your CLAUDE.md, AGENTS.md and .claude/ stay yours."
      >
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted">
              Refresh the skills in .mosim/. Safe any time; it only changes what's out of date.
            </span>
            <Button
              icon={Wand2}
              className="ml-auto"
              loading={installing === "mosim"}
              onClick={() => install("mosim")}
            >
              Refresh skills
            </Button>
          </div>
          <div className="flex items-center gap-3 border-t border-line pt-3">
            <span className="text-sm text-muted">
              Using Claude Code or Codex outside Mosim? Add a Mosim note to CLAUDE.md/AGENTS.md and
              the skills and permission rules to .claude/ and .agents/.
            </span>
            <Button
              variant="outline"
              className="ml-auto shrink-0"
              loading={installing === "game"}
              onClick={() => install("game")}
            >
              Add to game files
            </Button>
          </div>
        </Card>
      </Group>
    </>
  );
}

export function Appearance() {
  const { theme, density, reduceMotion, accent, fontSize, set } = usePreferences();
  return (
    <Group title="Look">
      <Card className="grid divide-y divide-line">
        <SettingRow title="Theme">
          <Segmented
            size="sm"
            label="Theme"
            value={theme}
            onChange={(v) => set({ theme: v })}
            options={[
              { value: "dark", label: "Dark" },
              { value: "light", label: "Light" },
              { value: "system", label: "System" },
            ]}
          />
        </SettingRow>
        <SettingRow title="Accent" hint="The colour of your own actions. Agent work stays iris.">
          <div className="flex items-center gap-1.5">
            {(["mint", "coral", "amber", "teal", "blue", "rose"] as const).map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={accent === a}
                aria-label={a}
                title={a}
                onClick={() => {
                  set({ accent: a });
                }}
                data-accent-swatch={a}
                className={cn(
                  "size-5 rounded-full border-2 transition-transform",
                  accent === a ? "scale-110 border-fg" : "border-transparent hover:scale-105",
                )}
              />
            ))}
          </div>
        </SettingRow>
        <SettingRow title="Font size">
          <Segmented
            size="sm"
            label="Font size"
            value={fontSize}
            onChange={(v) => set({ fontSize: v })}
            options={[
              { value: "small", label: "Small" },
              { value: "default", label: "Default" },
              { value: "large", label: "Large" },
              { value: "larger", label: "Larger" },
            ]}
          />
        </SettingRow>
        <SettingRow title="Density" hint="Compact uses 24 px rows and controls.">
          <Segmented
            size="sm"
            label="Density"
            value={density}
            onChange={(v) => set({ density: v })}
            options={[
              { value: "comfortable", label: "Comfortable" },
              { value: "compact", label: "Compact" },
            ]}
          />
        </SettingRow>
        <SettingRow title="Reduce motion" hint="Turns animations into fades.">
          <Switch
            label="Reduce motion"
            checked={reduceMotion}
            onChange={(v) => set({ reduceMotion: v })}
          />
        </SettingRow>
      </Card>
    </Group>
  );
}
