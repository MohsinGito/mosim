/**
 * The JSON Schema generated from the property table (`schemas/phaser-props.schema.json`).
 * `props.test.ts` fails when the file is stale; `npm run gen:props -w @mosim/runtime` rewrites it.
 */
import type { Json, JsonObject } from "../json";
import type { PropDef } from "./table";
import { TYPES } from "./table";

function propSchema(p: PropDef): JsonObject {
  const out: JsonObject = { description: p.doc };
  switch (p.type) {
    case "number":
      out.type = "number";
      if (p.min !== undefined) out.minimum = p.min;
      if (p.max !== undefined) out.maximum = p.max;
      break;
    case "color":
      out.type = "integer";
      out.minimum = 0;
      out.maximum = 0xffffff;
      break;
    case "boolean":
      out.type = "boolean";
      break;
    default:
      out.type = "string";
  }
  out.default = p.default;
  // Where plain Phaser code writes it (doc 25 Part B), for the daemon's edit sites and trace report.
  out["x-code"] = p.code as JsonObject;
  return out;
}

/** One Phaser object's properties: `{ "type": "Image", "x": 640, … }`. */
export function propsSchema(): JsonObject {
  const defs: JsonObject = {};
  for (const t of TYPES) {
    const properties: JsonObject = { type: { const: t.type } };
    for (const p of t.props) properties[p.name] = propSchema(p);
    defs[t.type] = {
      type: "object",
      description: `Phaser ${t.type} (this.add.${t.factory}).`,
      properties,
      additionalProperties: false,
    };
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://mosim.dev/schema/phaser-props.json",
    title: "Phaser properties",
    description:
      "Generated from runtime/src/core/props/table.ts (doc 25 C1); don't edit by hand. The editable properties of each Phaser type Mosim supports, keyed by `type`.",
    type: "object",
    required: ["type"],
    properties: { type: { enum: TYPES.map((t) => t.type) as Json[] } },
    oneOf: TYPES.map((t) => ({ $ref: `#/$defs/${t.type}` })) as Json[],
    $defs: defs,
  };
}
