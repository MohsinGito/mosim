// Mosim's playable helper, put at the top of every packed playable (plan `studio-content`,
// Phase 6). The playable's code reads its settings here and calls `install()` for the install
// button; the network's own call is filled in when it's packed. In Studio's live view it also
// takes setting changes and tells Studio what the player picked. Kept tiny: it ships in the ad.
(() => {
  const boot = window.__mosimPlayable || {};
  const listeners = [];
  const inStudio = boot.network === "preview";
  const tell = (msg) => {
    if (inStudio && window.parent !== window)
      window.parent.postMessage({ mosim: "playable", ...msg }, "*");
  };
  const doc = boot.doc || { steps: [], things: [], knobs: [] };
  const knobIn = (list, id) => (list || []).find((k) => k.id === id);
  const api = {
    network: boot.network,
    doc,
    // biome-ignore lint/complexity/useOptionalChain: ads run on phones too old for `?.` (iOS 13.0)
    step: (doc.steps[0] || {}).id || null,
    picking: false,
    /** The current step's settings (`level`, `seconds`, `difficulty`, `hint`, `text`…). */
    stepNow() {
      return doc.steps.find((s) => s.id === api.step) || doc.steps[0] || {};
    },
    /** A setting's value: the current step's knob, else the whole ad's, else `fallback`. */
    knob(id, fallback) {
      const k = knobIn(api.stepNow().knobs, id) || knobIn(doc.knobs, id);
      return k ? k.value : fallback;
    },
    /** A thing's setting (`thing("coins", "count", 24)`). */
    thing(thing, id, fallback) {
      const t = (doc.things || []).find((x) => x.id === thing);
      const k = t && knobIn(t.knobs, id);
      return k ? k.value : fallback;
    },
    /** Called with the settings each time they change in Studio's live view. */
    on(fn) {
      listeners.push(fn);
    },
    /** Moves to a step (by id); Studio's step bar follows. */
    goto(id) {
      api.step = id;
      tell({ t: "step", step: id });
      for (const fn of listeners) fn(doc, "step");
    },
    /** The player tapped a thing: in Studio's pick mode, Studio shows its settings. */
    pick(id) {
      if (api.picking) tell({ t: "pick", thing: id });
      return api.picking;
    },
    /** The install button. */
    install() {
      tell({ t: "install" });
      openStore(boot.store || "");
    },
    /** The playable is over (shows the end card). */
    end() {
      tell({ t: "end" });
    },
    /** Runs `fn` once the ad may start (after MRAID says it's ready, when the network uses it). */
    ready(fn) {
      const m = window.mraid;
      // biome-ignore lint/complexity/useOptionalChain: ads run on phones too old for `?.` (iOS 13.0)
      if (!m || !m.getState) return void fn();
      const go = () =>
        m.isViewable && !m.isViewable()
          ? m.addEventListener("viewableChange", function v(on) {
              if (on) {
                m.removeEventListener("viewableChange", v);
                fn();
              }
            })
          : fn();
      if (m.getState() === "loading") m.addEventListener("ready", go);
      else go();
    },
  };
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!inStudio || !d || d.mosim !== "studio") return;
    if (d.t === "doc" && d.doc) {
      Object.assign(doc, d.doc);
      for (const fn of listeners) fn(doc, "doc");
    } else if (d.t === "pick") api.picking = Boolean(d.on);
    else if (d.t === "goto" && d.step) api.goto(d.step);
    else if (d.t === "restart") location.reload();
  });
  /** The network's install call, put in when packed (`url` is the store page). */
  // biome-ignore lint/correctness/noUnusedFunctionParameters: the packed call reads it
  function openStore(url) {
    // {install}
  }
  window.mosimPlayable = api;
  tell({ t: "loaded" });
})();
