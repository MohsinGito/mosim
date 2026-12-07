import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId, usePublish } from "@/data/project";
import type { AccountKind } from "@/generated/AccountKind";
import type { Ask } from "@/generated/Ask";
import type { Plan } from "@/generated/Plan";
import type { PublishRun } from "@/generated/PublishRun";
import type { PublishState } from "@/generated/PublishState";
import type { StepRun } from "@/generated/StepRun";
import type { StepSpec } from "@/generated/StepSpec";
import type { Target } from "@/generated/Target";
import {
  Badge,
  Button,
  Card,
  confirmDelete,
  Dialog,
  Dot,
  EmptyState,
  Field,
  Input,
  Section,
  Segmented,
  Skeleton,
  Switch,
  Textarea,
  type Tone,
} from "@/kit";
import { ExternalLink, KeyRound, RotateCw, Send, Square } from "@/kit/icons";
import { ago, cn } from "@/lib/utils";
import { AskMosimLink } from "./Agents";

/** A run step's dot. */
function stepTone(s: StepRun["status"]): Tone {
  return s === "ok" ? "ok" : s === "failed" ? "bad" : s === "running" ? "iris" : "neutral";
}

function runTone(r: PublishRun): Tone {
  return r.status === "done"
    ? "ok"
    : r.status === "failed"
      ? "bad"
      : r.status === "confirm"
        ? "warn"
        : r.status === "running"
          ? "iris"
          : "neutral";
}

/** A step's own arguments (beside `use` in the file), as `key: value` text. */
function argsText(step: StepSpec): string {
  const skip = new Set(["use", "label", "when", "confirm"]);
  return Object.entries(step as Record<string, unknown>)
    .filter(([k]) => !skip.has(k))
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" · ");
}

/**
 * Publish (doc 16): the target's pipeline (agent-written), its accounts, Publish… (plan,
 * preview, confirm, live run), and recent runs with Retry from the step that failed.
 */
export function PublishPage({
  target,
  account,
}: {
  target: Target;
  /** An account kind to connect right away (a Ready row's fix). */
  account: string | undefined;
}) {
  const state = usePublish();
  const projectId = useProjectId();
  const [publishing, setPublishing] = useState(false);
  const [connect, setConnect] = useState<string | null>(account ?? null);
  const [selected, setSelected] = useState<string | undefined>();
  useEffect(() => setConnect(account ?? null), [account]);
  if (!state) return <Skeleton lines={6} className="p-5" />;
  const entry = state.pipelines.find((p) => p.target === target.id);
  const runs = state.runs.filter((r) => r.target === target.id);
  const live = state.running?.target === target.id ? state.running : undefined;
  const shown = live ?? runs.find((r) => r.id === selected) ?? runs[0];

  const starter = async () => {
    if (!projectId) return;
    try {
      await rpc("publish.starter", { project: projectId, target: target.id });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!entry?.pipeline) {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <EmptyState
          art="spark"
          title="No publish pipeline yet"
          action={
            <div className="flex items-center gap-3">
              <Button onClick={() => void starter()}>Start from the smallest</Button>
              <AskMosimLink label="Write publish pipeline" />
            </div>
          }
        >
          {entry?.error
            ? `The pipeline file can't be read: ${entry.error}`
            : "Publish runs the steps this game needs: an agent reads the game (stores, server, catalog, crash SDKs) and writes them. You preview and confirm every run."}
        </EmptyState>
      </div>
    );
  }
  const pipeline = entry.pipeline;
  const errors = entry.problems.filter((p) => p.level === "error");
  const kinds = new Map(state.accounts.map((k) => [k.id, k]));

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-5 overflow-auto p-5">
      <div className="grid content-start gap-5">
        <Section
          title="Pipeline"
          description={`.mosim/build/publish/${target.id}.publish.json · written by an agent, yours to edit`}
          actions={
            <div className="flex items-center gap-3">
              <AskMosimLink label="Write publish pipeline" />
              <Button
                size="sm"
                variant="primary"
                icon={Send}
                disabled={errors.length > 0 || !!state.running}
                title={errors[0]?.message ?? (state.running ? "A publish run is going" : undefined)}
                onClick={() => setPublishing(true)}
              >
                Publish…
              </Button>
            </div>
          }
        >
          <Card className="grid gap-1 px-3 py-2">
            {pipeline.steps.map((s, i) => (
              <div key={JSON.stringify(s)} className="flex min-h-7 items-start gap-2 text-sm">
                <span className="w-5 shrink-0 text-right text-faint">{i + 1}</span>
                <span className="grid min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="font-mono">{s.use}</span>
                    {s.label ? <span className="text-muted">{s.label}</span> : null}
                    {s.confirm ? <Badge tone="warn">asks again</Badge> : null}
                    {s.when ? <Badge>when {s.when}</Badge> : null}
                  </span>
                  <span className="truncate text-xs text-faint" title={argsText(s)}>
                    {argsText(s)}
                  </span>
                </span>
              </div>
            ))}
          </Card>
          {entry.problems.length > 0 ? (
            <div className="grid gap-1">
              {entry.problems.map((p) => (
                <div
                  key={p.message}
                  className={cn("text-xs", p.level === "error" ? "text-bad" : "text-warn")}
                >
                  {p.message}
                </div>
              ))}
            </div>
          ) : null}
        </Section>
        <Accounts state={state} needed={entry.missing} onConnect={setConnect} />
        {runs.length > 0 ? (
          <Section title="Runs">
            <Card className="grid gap-0.5 p-1">
              {runs.map((r) => (
                <button
                  type="button"
                  key={r.id}
                  onClick={() => setSelected(r.id)}
                  className={cn(
                    "flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left text-sm hover:bg-surface-3",
                    shown?.id === r.id && "bg-surface-3",
                  )}
                >
                  <Dot tone={runTone(r)} live={r.status === "running"} />
                  <span>{r.preview ? "Preview" : "Publish"}</span>
                  <span className="text-muted">{r.status}</span>
                  <span className="ml-auto text-xs text-faint">
                    {r.by} · {ago(r.started)}
                  </span>
                </button>
              ))}
            </Card>
          </Section>
        ) : null}
      </div>
      <div className="grid content-start gap-3">
        {shown ? (
          <RunView run={shown} log={live ? state.log : undefined} />
        ) : (
          <EmptyState compact title="No runs yet">
            Publish… shows the plan, previews every step (nothing is committed), then asks you to
            confirm.
          </EmptyState>
        )}
      </div>
      {publishing ? (
        <PublishDialog
          target={target.id}
          state={state}
          onClose={() => setPublishing(false)}
          onRun={(id) => setSelected(id)}
        />
      ) : null}
      <AccountDialog
        key={connect ?? ""}
        kind={connect ? kinds.get(connect) : undefined}
        onClose={() => setConnect(null)}
      />
    </div>
  );
}

/** Connected accounts, and the ones this pipeline still needs. */
function Accounts({
  state,
  needed,
  onConnect,
}: {
  state: PublishState;
  needed: string[];
  onConnect: (kind: string) => void;
}) {
  const projectId = useProjectId();
  const label = (id: string) => state.accounts.find((k) => k.id === id)?.label ?? id;
  const remove = async (kind: string) => {
    const yes = await confirmDelete({
      title: `Remove the ${label(kind)} account?`,
      description: "It's taken out of your keychain. You can connect it again later.",
      action: "Remove",
    });
    if (!yes) return;
    try {
      await rpc("publish.account.remove", { kind });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  if (!projectId) return null;
  return (
    <Section
      title="Accounts"
      description="Kept in your OS keychain, never in files; agents never get them."
    >
      <Card className="grid gap-1 px-3 py-2">
        {needed.map((k) => (
          <div key={k} className="flex min-h-7 items-center gap-2 text-sm">
            <Dot tone="warn" />
            <span className="flex-1">{label(k)}: this pipeline needs it</span>
            <Button size="sm" variant="primary" icon={KeyRound} onClick={() => onConnect(k)}>
              Connect
            </Button>
          </div>
        ))}
        {state.connected.map((a) => (
          <div key={a.kind} className="flex min-h-7 items-center gap-2 text-sm">
            <Dot tone="ok" />
            <span className="w-36 shrink-0">{label(a.kind)}</span>
            <span className="min-w-0 flex-1 truncate text-muted">{a.summary}</span>
            <Button size="sm" variant="ghost" onClick={() => onConnect(a.kind)}>
              Replace
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void remove(a.kind)}>
              Disconnect
            </Button>
          </div>
        ))}
        {needed.length === 0 && state.connected.length === 0 ? (
          <div className="text-sm text-muted">
            This pipeline needs no accounts. Steps that upload ask for theirs here.
          </div>
        ) : null}
      </Card>
    </Section>
  );
}

/** One run: its steps live, the confirm it waits for, Retry from the failed step. */
function RunView({ run, log }: { run: PublishRun; log: string[] | undefined }) {
  const projectId = useProjectId();
  const [guard, setGuard] = useState("");
  const call = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const failedStep = run.steps.find((s) => s.status === "failed");
  const steam = failedStep?.detail?.includes("Steam Guard");
  return (
    <Card className="grid gap-3 p-3">
      <div className="flex items-center gap-2">
        <Dot tone={runTone(run)} live={run.status === "running"} />
        <span className="font-semibold">
          {run.preview ? "Preview" : "Publish"} · {run.status}
        </span>
        <span className="text-xs text-faint">{run.id}</span>
        {run.status === "running" || run.status === "confirm" ? (
          <Button
            size="sm"
            variant="danger"
            icon={Square}
            className="ml-auto"
            onClick={() =>
              projectId && void call(() => rpc("publish.cancel", { project: projectId }))
            }
          >
            Stop
          </Button>
        ) : null}
      </div>
      {run.status === "confirm" && projectId ? (
        <div className="flex items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface-2 p-2 text-sm">
          <span className="flex-1">
            Next: <b>{run.steps.find((s) => s.index === run.at)?.text}</b>. Go ahead?
          </span>
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              void call(() => rpc("publish.confirm", { project: projectId, yes: true }))
            }
          >
            Continue
          </Button>
          <Button
            size="sm"
            onClick={() =>
              void call(() => rpc("publish.confirm", { project: projectId, yes: false }))
            }
          >
            Stop here
          </Button>
        </div>
      ) : null}
      <div className="grid gap-1.5">
        {run.steps.map((s) => (
          <div key={s.index} className="flex items-start gap-2 text-sm">
            <Dot tone={stepTone(s.status)} live={s.status === "running"} className="mt-1.5" />
            <span className="grid min-w-0 flex-1">
              <span className={cn(s.status === "skipped" && "text-faint")}>{s.text}</span>
              {s.detail ? (
                <span className={cn("text-xs", s.status === "failed" ? "text-bad" : "text-muted")}>
                  {s.detail}
                </span>
              ) : null}
            </span>
            {s.link ? (
              <a
                href={s.link}
                target="_blank"
                rel="noreferrer"
                className="text-muted hover:text-fg"
                title={s.link}
              >
                <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>
        ))}
      </div>
      {!run.preview && (run.status === "failed" || run.status === "stopped") && projectId ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
          {steam ? (
            <Input
              placeholder="Steam Guard code"
              value={guard}
              onChange={(e) => setGuard(e.target.value)}
              className="w-40"
            />
          ) : null}
          <Button
            size="sm"
            variant="primary"
            icon={RotateCw}
            onClick={() =>
              void call(() =>
                rpc("publish.retry", {
                  project: projectId,
                  run: run.id,
                  ...(guard ? { inputs: { steamGuard: guard } } : {}),
                }),
              )
            }
          >
            Retry from this step
          </Button>
          <AskMosimLink label="Write publish pipeline" />
          <span className="text-xs text-muted">Steps that succeeded don't run again.</span>
        </div>
      ) : null}
      {log && log.length > 0 ? (
        <pre className="scroll-thin max-h-56 overflow-auto rounded-[var(--radius-control)] bg-surface-2 p-2 font-mono text-xs text-muted">
          {log.slice(-200).join("\n")}
        </pre>
      ) : null}
    </Card>
  );
}

/** An `ask` field. */
function AskField({
  ask,
  value,
  onChange,
}: {
  ask: Ask;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const label = ask.label ?? ask.id;
  if (ask.type === "select" && ask.options?.length) {
    return (
      <Field label={label}>
        <Segmented
          label={label}
          size="sm"
          value={String(value ?? "")}
          onChange={onChange}
          options={ask.options.map((o) => ({ value: o, label: o }))}
        />
      </Field>
    );
  }
  if (ask.type === "bool") {
    return (
      <Field label={label}>
        <Switch label={label} checked={value === true} onChange={onChange} />
      </Field>
    );
  }
  if (ask.type === "text") {
    return (
      <Field label={label}>
        <Textarea rows={3} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
      </Field>
    );
  }
  return (
    <Field label={ask.type === "percent" ? `${label} (%)` : label}>
      <Input
        type="number"
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        className="w-32"
      />
    </Field>
  );
}

/**
 * Publish…: the ask fields, the plan as plain lines and what the confirm screen shows, then
 * Preview (every step's dry run) and, once it passes, Publish.
 */
function PublishDialog({
  target,
  state,
  onClose,
  onRun,
}: {
  target: string;
  state: PublishState;
  onClose: () => void;
  onRun: (id: string) => void;
}) {
  const projectId = useProjectId();
  const [inputs, setInputs] = useState<Record<string, unknown>>({});
  const [plan, setPlan] = useState<Plan | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(inputs);
  useEffect(() => {
    if (!projectId) return;
    setPreviewId(null);
    rpc("publish.plan", { project: projectId, target, inputs: JSON.parse(key) })
      .then(setPlan)
      .catch((e: Error) => toast.error(e.message));
  }, [projectId, target, key]);
  const preview = useMemo(
    () =>
      state.runs.find((r) => r.id === previewId) ??
      (state.running?.id === previewId ? state.running : undefined),
    [state, previewId],
  );
  const values = { ...(plan?.inputs ?? {}), ...inputs };
  const start = async (apply: boolean) => {
    if (!projectId) return;
    setBusy(true);
    try {
      const run = apply
        ? await rpc("publish.apply", {
            project: projectId,
            target,
            preview: previewId ?? "",
            inputs: values,
          })
        : await rpc("publish.preview", { project: projectId, target, inputs: values });
      if (apply) {
        onRun(run.id);
        onClose();
      } else setPreviewId(run.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const passed = preview?.status === "done";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Publish ${target}`}
      description="Preview runs every step's dry run: store calls validate, nothing is committed. Then you publish."
      className="w-[min(720px,94vw)]"
      footer={
        <div className="flex items-center gap-2">
          {plan && plan.accounts.length > 0 ? (
            <span className="text-xs text-warn">Connect {plan.accounts.join(", ")} first</span>
          ) : null}
          <Button className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy && !passed}
            disabled={
              !plan?.ready || (plan?.accounts.length ?? 0) > 0 || preview?.status === "running"
            }
            onClick={() => void start(false)}
          >
            {preview ? "Preview again" : "Preview"}
          </Button>
          <Button
            variant="primary"
            icon={Send}
            disabled={!passed || busy}
            title={passed ? undefined : "Preview first: it must pass"}
            onClick={() => void start(true)}
          >
            Publish
          </Button>
        </div>
      }
    >
      <div className="grid max-h-[64vh] gap-4 overflow-auto p-4">
        {!plan ? (
          <Skeleton lines={4} />
        ) : (
          <>
            {plan.ask.length > 0 ? (
              <div className="grid gap-3">
                {plan.ask.map((a) => (
                  <AskField
                    key={a.id}
                    ask={a}
                    value={values[a.id]}
                    onChange={(v) => setInputs((i) => ({ ...i, [a.id]: v }))}
                  />
                ))}
              </div>
            ) : null}
            {plan.show.length > 0 ? (
              <Card className="grid gap-1 px-3 py-2 text-sm">
                {plan.show.map((s) => (
                  <div key={s.label} className="flex gap-3">
                    <span className="w-24 shrink-0 text-muted">{s.label}</span>
                    <span className="min-w-0 whitespace-pre-wrap">{s.value}</span>
                  </div>
                ))}
              </Card>
            ) : null}
            <div className="grid gap-1.5">
              {(preview?.steps ?? []).length > 0
                ? preview?.steps.map((s) => (
                    <div key={s.index} className="flex items-start gap-2 text-sm">
                      <Dot
                        tone={stepTone(s.status)}
                        live={s.status === "running"}
                        className="mt-1.5"
                      />
                      <span className="grid">
                        <span className={cn(s.status === "skipped" && "text-faint")}>{s.text}</span>
                        {s.detail ? (
                          <span
                            className={cn(
                              "text-xs",
                              s.status === "failed" ? "text-bad" : "text-muted",
                            )}
                          >
                            {s.detail}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  ))
                : plan.lines.map((l) => (
                    <div key={l.index} className="flex items-center gap-2 text-sm">
                      <span className="w-5 text-right text-faint">{l.index + 1}</span>
                      <span className={cn(l.skipped && "text-faint")}>{l.text}</span>
                      {l.confirm ? <Badge tone="warn">asks again</Badge> : null}
                    </div>
                  ))}
            </div>
            {plan.problems.map((p) => (
              <div
                key={p.message}
                className={cn("text-xs", p.level === "error" ? "text-bad" : "text-warn")}
              >
                {p.message}
              </div>
            ))}
            {preview?.status === "failed" ? (
              <div className="text-sm text-bad">
                The preview failed: nothing was published. Fix what it says and preview again.
              </div>
            ) : passed ? (
              <div className="text-sm text-ok">Every step's dry run passed.</div>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Connects a store or host account: its fields go to the OS keychain. */
export function AccountDialog({
  kind,
  onClose,
}: {
  kind: AccountKind | undefined;
  onClose: () => void;
}) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (!kind) return null;
  const save = async () => {
    setBusy(true);
    try {
      await rpc("publish.account.set", { kind: kind.id, fields });
      toast.success(`${kind.label} connected`);
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Connect ${kind.label}`}
      description={kind.can}
      className="w-[min(560px,92vw)]"
      footer={
        <div className="flex items-center gap-2">
          <a
            href={kind.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-xs text-muted hover:text-fg"
          >
            Where to get it <ExternalLink className="size-3" />
          </a>
          <Button className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Connect
          </Button>
        </div>
      }
    >
      <div className="grid gap-3 p-4">
        {kind.fields.map((f) => (
          <Field key={f.key} label={f.label} hint={f.hint || undefined}>
            {f.multiline ? (
              <Textarea
                rows={5}
                mono
                value={fields[f.key] ?? ""}
                onChange={(e) => setFields((s) => ({ ...s, [f.key]: e.target.value }))}
              />
            ) : (
              <Input
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                value={fields[f.key] ?? ""}
                onChange={(e) => setFields((s) => ({ ...s, [f.key]: e.target.value }))}
              />
            )}
          </Field>
        ))}
        <p className="text-xs text-muted">
          Kept in your OS keychain. Mosim shows what it is, never the secret again. In CI, set it as{" "}
          <span className="font-mono">
            MOSIM_SECRET_ACCOUNT_{kind.id.toUpperCase().replaceAll("-", "_")}
          </span>
          .
        </p>
      </div>
    </Dialog>
  );
}

/** "Build on a Mac": a computer on the network that builds what this one can't. */
export function HostDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("http://");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const id =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "mac";
      await rpc("build.host.save", {
        host: { id, name: name || "Mac", url, platforms: ["ios", "macos"] },
        token,
      });
      toast.success(`iOS and macOS builds go to ${name || "the Mac"}`);
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Build on a Mac"
      description="iOS and macOS apps need Xcode. A Mac on your network running Mosim builds them for this computer; its devices and logs stay on that Mac."
      className="w-[min(520px,92vw)]"
      footer={
        <div className="flex gap-2">
          <Button className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!token} onClick={() => void save()}>
            Add
          </Button>
        </div>
      }
    >
      <div className="grid gap-3 p-4">
        <p className="text-xs text-muted">
          On the Mac:{" "}
          <span className="font-mono">
            MOSIM_HOST=0.0.0.0 MOSIM_TOKEN=&lt;a long secret&gt; mosim daemon
          </span>
          , then enter its address and that token here.
        </p>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Studio Mac" />
        </Field>
        <Field label="Address" hint="Its URL and port, like http://192.168.1.20:7420">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <Field label="Token" hint="Kept in your OS keychain">
          <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/** CI: the same builds and pipelines headless in the user's own runners (GitHub Actions). */
export function CiSection() {
  const projectId = useProjectId();
  const state = usePublish();
  const write = async () => {
    if (!projectId) return;
    try {
      const path = await rpc("build.ci.write", { project: projectId });
      toast.success(`Wrote ${path}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Section
      title="CI"
      description="Every target built by `mosim build run` in your own GitHub Actions; Publish on demand with accounts from repository secrets."
      className="max-w-[860px]"
      actions={
        <div className="flex items-center gap-3">
          <AskMosimLink label="Write CI workflow" />
          <Button size="sm" onClick={() => void write()}>
            {state?.ci ? "Rewrite from targets" : "Write workflow"}
          </Button>
        </div>
      }
    >
      <Card className="px-3 py-2 text-sm text-muted">
        {state?.ci ? (
          <>
            <span className="font-mono">.github/workflows/mosim.yml</span> exists. Repository
            secrets named <span className="font-mono">MOSIM_SECRET_ACCOUNT_…</span> carry each
            account.
          </>
        ) : (
          "No workflow yet: write Mosim's from the targets, or let an agent fit it to the game."
        )}
      </Card>
    </Section>
  );
}
