/**
 * Monaco, the editor inside VS Code and Cursor, set up for the Code area: bundled workers (no
 * CDN, so it works offline and under the desktop app's CSP) and a theme read from Mosim's tokens.
 */
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

// The editor sees one file at a time, not the game's packages: type errors would be about
// imports it can't see. Syntax errors still show.
for (const defaults of [
  monaco.typescript.typescriptDefaults,
  monaco.typescript.javascriptDefaults,
]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
}

export const THEME = "mosim";

/** (Re)defines the `mosim` theme from the current token values (dark or light). */
export function defineTheme() {
  const css = getComputedStyle(document.documentElement);
  const color = (token: string) => css.getPropertyValue(`--${token}`).trim();
  const rule = (token: string) => color(token).replace("#", "");
  const dark = document.documentElement.dataset.theme !== "light";
  monaco.editor.defineTheme(THEME, {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: rule("faint"), fontStyle: "italic" },
      { token: "keyword", foreground: rule("iris") },
      { token: "string", foreground: rule("ok") },
      { token: "number", foreground: rule("warn") },
      { token: "type", foreground: rule("info") },
      { token: "type.identifier", foreground: rule("info") },
    ],
    colors: {
      "editor.background": color("bg"),
      "editor.foreground": color("fg"),
      "editorLineNumber.foreground": color("faint"),
      "editorLineNumber.activeForeground": color("muted"),
      "editor.lineHighlightBackground": color("surface"),
      "editor.lineHighlightBorder": color("surface"),
      "editor.selectionBackground": color("surface-3"),
      "editorCursor.foreground": color("accent"),
      "editorIndentGuide.background1": color("line"),
      "editorIndentGuide.activeBackground1": color("line-2"),
      "editorWidget.background": color("surface"),
      "editorWidget.border": color("line-2"),
      "editorGutter.background": color("bg"),
      "scrollbarSlider.background": `${color("surface-3")}99`,
      "scrollbarSlider.hoverBackground": color("surface-3"),
    },
  });
  monaco.editor.setTheme(THEME);
}

/** The model for a project file: one per file, kept while its tab is open (undo survives). */
export function modelFor(project: string, path: string, text: string): monaco.editor.ITextModel {
  const uri = monaco.Uri.from({ scheme: "file", path: `/${project}/${path}` });
  return monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, undefined, uri);
}

export function disposeModel(project: string, path: string) {
  monaco.editor
    .getModel(monaco.Uri.from({ scheme: "file", path: `/${project}/${path}` }))
    ?.dispose();
}

export { monaco };
