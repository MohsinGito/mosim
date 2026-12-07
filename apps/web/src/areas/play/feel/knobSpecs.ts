/**
 * Global feel knobs (doc 08): one value in `.mosim/content/feel/profile.json` scales every sequence at
 * runtime.
 */
import type { NumberStyle } from "@mosim/runtime";

export type Knob = "juice" | "shake" | "hitstop" | "number";

export interface KnobSpec {
  key: Exclude<Knob, "number">;
  label: string;
  hint: string;
  min: number;
  max: number;
}

export const KNOBS: KnobSpec[] = [
  {
    key: "juice",
    label: "Juice",
    hint: "Overall intensity: shake, punch, squash, flash, particles",
    min: 0,
    max: 2,
  },
  { key: "shake", label: "Shake scale", hint: "Extra scale for every shake", min: 0, max: 3 },
  {
    key: "hitstop",
    label: "Hit-stop scale",
    hint: "Length of every freeze and slow-mo",
    min: 0,
    max: 3,
  },
];

export const NUMBER_STYLES: { value: NumberStyle; label: string; hint: string }[] = [
  { value: "pop", label: "Pop", hint: "Pops in, then rises and fades" },
  { value: "float", label: "Float", hint: "Appears full size, floats higher" },
  { value: "punch", label: "Punch", hint: "Slams in from big" },
  { value: "plain", label: "Plain", hint: "No pop, short rise" },
];
