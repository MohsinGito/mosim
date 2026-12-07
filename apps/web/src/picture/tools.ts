import type { ShapeKind } from "@/generated/ShapeKind";
import type { IconType } from "@/kit/icons";
import {
  BrushIcon,
  CircleIcon,
  CropFrameIcon,
  EraserIcon,
  GradientIcon,
  LassoIcon,
  MoveIcon,
  PaintBucketIcon,
  PipetteIcon,
  RectangleIcon,
  RefreshIcon,
  ShearIcon,
  SquareDashedIcon,
  StampIcon,
  TypeIcon,
  WandIcon,
} from "@/kit/icons";
import type { BrushSettings, Mode } from "./engine/protocol";

export type Tool =
  | "move"
  | "box"
  | "ellipse"
  | "lasso"
  | "polygon"
  | "wand"
  | "crop"
  | "brush"
  | "eraser"
  | "restore"
  | "clone"
  | "fill"
  | "gradient"
  | "pick"
  | "text"
  | "shape";

export interface ToolInfo {
  id: Tool;
  name: string;
  key: string;
  icon: IconType;
  /** What it does, in a few words (the tooltip). */
  tip: string;
}

/** The tools, in rail order; `null` splits groups. */
export const TOOLS: (ToolInfo | null)[] = [
  { id: "move", name: "Move", key: "V", icon: MoveIcon, tip: "Move, size and turn a layer" },
  null,
  { id: "box", name: "Box select", key: "M", icon: SquareDashedIcon, tip: "Select a box" },
  { id: "ellipse", name: "Round select", key: "O", icon: CircleIcon, tip: "Select a circle" },
  { id: "lasso", name: "Lasso", key: "L", icon: LassoIcon, tip: "Select by drawing round it" },
  {
    id: "polygon",
    name: "Point lasso",
    key: "P",
    icon: ShearIcon,
    tip: "Select by clicking corners",
  },
  { id: "wand", name: "Magic wand", key: "W", icon: WandIcon, tip: "Select by color" },
  null,
  { id: "crop", name: "Crop", key: "C", icon: CropFrameIcon, tip: "Cut the picture to a box" },
  null,
  { id: "brush", name: "Brush", key: "B", icon: BrushIcon, tip: "Paint" },
  { id: "eraser", name: "Eraser", key: "E", icon: EraserIcon, tip: "Rub out" },
  {
    id: "restore",
    name: "Bring back",
    key: "R",
    icon: RefreshIcon,
    tip: "Paint the original back",
  },
  {
    id: "clone",
    name: "Clone",
    key: "S",
    icon: StampIcon,
    tip: "Paint a copy of another spot (Alt-click it first)",
  },
  { id: "fill", name: "Fill", key: "G", icon: PaintBucketIcon, tip: "Fill an area of one color" },
  {
    id: "gradient",
    name: "Gradient",
    key: "D",
    icon: GradientIcon,
    tip: "Fade between two colors",
  },
  {
    id: "pick",
    name: "Color picker",
    key: "I",
    icon: PipetteIcon,
    tip: "Take a color from the picture",
  },
  null,
  { id: "text", name: "Text", key: "T", icon: TypeIcon, tip: "Add words (click or drag a box)" },
  { id: "shape", name: "Shape", key: "U", icon: RectangleIcon, tip: "Draw a box, circle, star…" },
];

export const TOOL_BY_KEY = new Map(
  TOOLS.filter((t): t is ToolInfo => t !== null).map((t) => [t.key.toLowerCase(), t.id]),
);

export const toolInfo = (id: Tool) => TOOLS.find((t) => t?.id === id) as ToolInfo;

export const SELECT_TOOLS: Tool[] = ["box", "ellipse", "lasso", "polygon", "wand"];
export const PAINT_TOOLS: Tool[] = ["brush", "eraser", "restore", "clone"];

/** Settings the tools share, kept while the app is open. */
export interface ToolSettings {
  brush: BrushSettings;
  /** The second color (gradients, swap with X). */
  back: string;
  mode: Mode;
  feather: number;
  tolerance: number;
  contiguous: boolean;
  /** What the shape tool draws. */
  shape: ShapeKind;
}

export const DEFAULT_SETTINGS: ToolSettings = {
  brush: {
    size: 24,
    hardness: 0.6,
    opacity: 1,
    flow: 1,
    spacing: 0.12,
    pressure: true,
    color: "#ffffff",
  },
  back: "#000000",
  mode: "replace",
  feather: 0,
  tolerance: 24,
  contiguous: true,
  shape: "rect",
};
