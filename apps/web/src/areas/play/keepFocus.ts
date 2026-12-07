import { useEffect } from "react";

/** How long after the game (re)loads it may still grab the keyboard as it boots. */
const BOOT_MS = 2000;

/** Where the user types: a terminal, a text box or an editor. */
function typing(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.closest(".xterm")) return true;
  return el.matches("input, textarea, select, [contenteditable=''], [contenteditable='true']");
}

/**
 * Games focus their own window when they boot (Phaser's `autoFocus`), which pulls the keyboard
 * out of the terminal on every reload the agent's edits cause. While the game in `frame` is
 * (re)loading, a grab like that is undone: the keyboard goes back to where the user was typing.
 * A click on the game still gives it the keyboard.
 */
export function useKeepTypingFocus(frame: () => HTMLElement | null, key: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key is a new frame element
  useEffect(() => {
    const el = frame();
    if (!el) return;
    let last: HTMLElement | null = typing(document.activeElement) ? document.activeElement : null;
    let lostAt = 0;
    let bootUntil = performance.now() + BOOT_MS;

    const onFocusIn = (e: FocusEvent) => {
      if (typing(e.target as Element)) last = e.target as HTMLElement;
    };
    const giveBack = () => {
      if (document.activeElement === el && typing(last)) last.focus();
    };
    // The game took the keyboard: give it back if that happened while it was booting.
    const onBlur = () => {
      lostAt = performance.now();
      setTimeout(() => {
        if (performance.now() < bootUntil) giveBack();
      }, 0);
    };
    // A (re)load: a grab just before it (the page booted early) or soon after it is undone.
    const onLoaded = () => {
      const now = performance.now();
      bootUntil = now + BOOT_MS;
      if (now - lostAt < BOOT_MS) giveBack();
    };
    const onLoading = () => {
      bootUntil = performance.now() + BOOT_MS * 5;
    };

    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("blur", onBlur);
    el.addEventListener("load", onLoaded);
    el.addEventListener("dom-ready", onLoaded);
    el.addEventListener("did-finish-load", onLoaded);
    el.addEventListener("did-start-loading", onLoading);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("blur", onBlur);
      el.removeEventListener("load", onLoaded);
      el.removeEventListener("dom-ready", onLoaded);
      el.removeEventListener("did-finish-load", onLoaded);
      el.removeEventListener("did-start-loading", onLoading);
    };
  }, [key]);
}
