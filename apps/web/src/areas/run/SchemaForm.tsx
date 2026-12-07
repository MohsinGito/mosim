import { useId } from "react";
import { Button, confirmDelete, Field, IconButton, Input, Select, Switch, Textarea } from "@/kit";
import { Plus, Trash2 } from "@/kit/icons";
import { cn } from "@/lib/utils";
import {
  columnLabel,
  defaultFor,
  isObject,
  type Json,
  type JsonSchema,
  pickBranch,
  resolveSchema,
  schemaType,
} from "./model";

/**
 * A form from a JSON Schema (doc 09): text, number, money, select, toggle, date and lists.
 * `root` resolves local `$ref`s. Fields the schema doesn't describe are kept as they are.
 */
export function SchemaForm({
  schema,
  root,
  value,
  onChange,
  disabled,
}: {
  schema: JsonSchema;
  root: unknown;
  value: Json;
  onChange: (value: Json) => void;
  disabled?: boolean;
}) {
  return (
    <SchemaField
      schema={schema}
      root={root}
      value={value}
      onChange={onChange}
      disabled={disabled ?? false}
      label=""
      depth={0}
    />
  );
}

interface FieldProps {
  schema: JsonSchema;
  root: unknown;
  value: Json | undefined;
  onChange: (value: Json) => void;
  disabled: boolean;
  label: string;
  depth: number;
  required?: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function SchemaField(props: FieldProps) {
  const schema = pickBranch(resolveSchema(props.schema, props.root), props.value, props.root);
  const type = schemaType(schema, props.value);
  const title = str(schema.title) ?? (props.label ? columnLabel(props.label) : "");
  const hint = str(schema.description);
  const label = `${title}${props.required ? "" : title ? " (optional)" : ""}`;
  const resolved = { ...props, schema };

  if (type === "object") return <ObjectField {...resolved} title={title} hint={hint} />;
  if (type === "array") return <ArrayField {...resolved} title={label} hint={hint} />;
  return (
    <Field label={label} hint={hint}>
      <Scalar {...resolved} type={type} title={title} />
    </Field>
  );
}

function ObjectField(props: FieldProps & { title: string; hint: string | undefined }) {
  const { schema, root, disabled, depth } = props;
  const value = isObject(props.value) ? (props.value as Record<string, Json>) : {};
  const properties = (isObject(schema.properties) ? schema.properties : {}) as Record<
    string,
    JsonSchema
  >;
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  // Keys the schema doesn't list (free-form objects like `rules`) show by their value's type.
  const extra = Object.keys(value).filter((k) => !(k in properties) && k !== "$schema");
  const free = schema.additionalProperties;
  const keys = [...Object.keys(properties).filter((k) => k !== "$schema"), ...extra];
  const body = (
    <div
      className={cn(
        "grid gap-x-4 gap-y-3",
        depth > 0
          ? "grid-cols-[repeat(auto-fill,minmax(180px,1fr))]"
          : "grid-cols-[repeat(auto-fill,minmax(240px,1fr))]",
      )}
    >
      {keys.map((key) => {
        const sub = properties[key] ?? (isObject(free) ? (free as JsonSchema) : {});
        return (
          <SchemaField
            key={key}
            schema={sub}
            root={root}
            label={key}
            value={value[key]}
            required={required.has(key) || !(key in properties)}
            disabled={disabled}
            depth={depth + 1}
            onChange={(v) => props.onChange({ ...value, [key]: v })}
          />
        );
      })}
      {keys.length === 0 ? <p className="text-sm text-faint">Nothing to edit here yet.</p> : null}
    </div>
  );
  if (depth === 0) return body;
  if (!props.title) return <div className="col-span-full">{body}</div>;
  return (
    <fieldset className="col-span-full grid gap-2 rounded-[var(--radius-card)] border border-line p-3">
      <legend className="px-1 text-xs font-medium text-muted">{props.title}</legend>
      {props.hint ? <p className="text-xs text-faint">{props.hint}</p> : null}
      {body}
    </fieldset>
  );
}

function ArrayField(props: FieldProps & { title: string; hint: string | undefined }) {
  const { schema, root, disabled, depth } = props;
  const list = Array.isArray(props.value) ? props.value : [];
  const items = resolveSchema(schema.items ?? {}, root);
  const itemType = schemaType(items, list[0]);
  const set = (next: Json[]) => props.onChange(next);

  if (itemType !== "object" && itemType !== "array") {
    // A list of plain values: one comma-separated line.
    return (
      <Field label={props.title} hint={props.hint ?? "Separate with commas"}>
        <Input
          disabled={disabled}
          defaultValue={list.map((v) => String(v)).join(", ")}
          onBlur={(e) => {
            const parts = e.target.value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            set(
              parts.map((p) => (itemType === "number" || itemType === "integer" ? Number(p) : p)),
            );
          }}
        />
      </Field>
    );
  }
  return (
    <div className="col-span-full grid gap-2">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-muted">{props.title}</span>
        <span className="text-xs text-faint">{list.length}</span>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={disabled}
          onClick={() => set([...list, defaultFor(items, root)])}
        >
          <Plus /> Add
        </Button>
      </div>
      {props.hint ? <p className="text-xs text-faint">{props.hint}</p> : null}
      {list.length === 0 ? (
        <p className="rounded-[var(--radius-card)] border border-dashed border-line p-3 text-sm text-faint">
          None yet. Add one with the button above.
        </p>
      ) : null}
      {list.map((item, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: list items have no stable id while edited
          key={i}
          className="relative rounded-[var(--radius-card)] border border-line bg-surface-2 p-3 pr-10"
        >
          <SchemaField
            schema={items}
            root={root}
            label=""
            value={item}
            required
            disabled={disabled}
            depth={depth + 1}
            onChange={(v) => set(list.map((x, j) => (j === i ? v : x)))}
          />
          <IconButton
            icon={Trash2}
            label="Remove"
            size="sm"
            disabled={disabled}
            className="absolute top-2 right-2"
            onClick={async () => {
              if (await confirmDelete({ title: "Remove this item?", action: "Remove" })) {
                set(list.filter((_, j) => j !== i));
              }
            }}
          />
        </div>
      ))}
    </div>
  );
}

function Scalar(props: FieldProps & { type: string; title: string }) {
  const { schema, value, disabled, type } = props;
  const id = useId();
  const options = Array.isArray(schema.enum) ? (schema.enum as Json[]) : null;
  if (options) {
    return (
      <Select
        label={props.title}
        value={String(value ?? "")}
        onChange={(v) => {
          const picked = options.find((o) => String(o) === v);
          props.onChange(picked ?? v);
        }}
        options={options.map((o) => ({ value: String(o), label: String(o) }))}
      />
    );
  }
  if (type === "boolean") {
    return (
      <Switch
        label={props.title}
        checked={value === true}
        disabled={disabled}
        onChange={(v) => props.onChange(v)}
      />
    );
  }
  if (type === "number" || type === "integer") {
    const money = schema.format === "money" || schema["x-format"] === "money";
    return (
      <div className="relative">
        {money ? (
          <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-sm text-faint">
            $
          </span>
        ) : null}
        <Input
          id={id}
          type="number"
          disabled={disabled}
          className={cn("tabular-nums", money && "pl-5")}
          value={typeof value === "number" ? value : ""}
          min={typeof schema.minimum === "number" ? schema.minimum : undefined}
          max={typeof schema.maximum === "number" ? schema.maximum : undefined}
          step={type === "integer" ? 1 : money ? 0.01 : "any"}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return props.onChange(null);
            const n = Number(raw);
            props.onChange(type === "integer" ? Math.round(n) : n);
          }}
        />
      </div>
    );
  }
  const format = str(schema.format);
  const text = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
  if (format === "date" || format === "date-time") {
    return (
      <Input
        id={id}
        type={format === "date" ? "date" : "datetime-local"}
        disabled={disabled}
        value={text}
        onChange={(e) => props.onChange(e.target.value)}
      />
    );
  }
  if (format === "markdown" || (typeof schema.maxLength === "number" && schema.maxLength > 200)) {
    return (
      <Textarea
        id={id}
        disabled={disabled}
        value={text}
        onChange={(e) => props.onChange(e.target.value)}
      />
    );
  }
  return (
    <Input
      id={id}
      disabled={disabled}
      value={text}
      placeholder={str(schema.examples) ?? ""}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}
