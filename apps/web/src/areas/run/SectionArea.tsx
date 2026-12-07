import { useState } from "react";
import { toast } from "sonner";
import { sectionIcon } from "@/app/sectionIcon";
import { useProjectId, useSections } from "@/data/project";
import { useRpcMutation } from "@/data/queries";
import { AreaHeader, Button, Card, EmptyState, Field, Input } from "@/kit";
import { LayoutDashboard, Plus } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { SectionPage } from "./SectionPage";

/** A section the game defines (doc 09), `#/section/<id>/<view>`; with no id, the list. */
export default function SectionArea() {
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const [id, ...rest] = path;
  if (id)
    return <SectionPage sectionId={id} path={rest} go={(p) => navigate("section", [id, ...p])} />;
  return <Sections />;
}

function Sections() {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const sections = (useSections() ?? []).filter((s) => !s.builtin);
  const create = useRpcMutation("section.new");
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const valid = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);

  const submit = async () => {
    if (!projectId || !valid) return;
    const files = await create.mutateAsync({
      project: projectId,
      id,
      ...(name.trim() ? { name: name.trim() } : {}),
    });
    toast.success(`Created ${id} (${files.length} files)`);
    navigate("section", [id]);
  };

  return (
    <>
      <AreaHeader title="Game sections" />
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="grid max-w-[760px] gap-6">
          <p className="text-sm text-muted">
            A game adds its own section (Seasons, Guilds admin, an events calendar) without any
            change to Mosim: a <code className="font-mono">section.json</code>, view specs, a skill
            and an adapter in <code className="font-mono">.mosim/sections/&lt;id&gt;/</code>. It
            shows with the game's tabs (placed by{" "}
            <code className="font-mono">.mosim/tabs.json</code>) with its own dock, checks and
            brief. Agents run <code className="font-mono">mosim section new &lt;id&gt;</code>.
          </p>
          {sections.length === 0 ? (
            <EmptyState art="signal" title="No game sections yet" compact>
              Create one below.
            </EmptyState>
          ) : (
            <div className="grid gap-2">
              {sections.map((s) => {
                const Icon = sectionIcon(s.icon);
                return (
                  <Card
                    key={s.id}
                    interactive
                    onClick={() => navigate("section", [s.id])}
                    className="flex items-center gap-3"
                  >
                    <Icon className="size-5 text-muted" />
                    <div className="grid">
                      <span className="text-sm font-medium">{s.name}</span>
                      <span className="text-xs text-muted">{s.description}</span>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
          <Card className="grid gap-3">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              <LayoutDashboard className="size-4 text-muted" /> New section
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Id" hint="Lowercase words joined by -, e.g. seasons">
                <Input
                  value={id}
                  onChange={(e) => setId(e.target.value.trim())}
                  placeholder="seasons"
                />
              </Field>
              <Field label="Name (optional)">
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Seasons"
                />
              </Field>
            </div>
            <Button
              variant="primary"
              className="justify-self-start"
              disabled={!valid || create.isPending}
              onClick={() => void submit()}
            >
              <Plus /> Create section
            </Button>
          </Card>
        </div>
      </div>
    </>
  );
}
