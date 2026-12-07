/**
 * Boards on screen, the one the user used last at the end: only it takes the keys (a release's plan
 * board and a session's board in the dock can show together).
 */
const onScreen: string[] = [];

/** Puts a board on screen, or makes it the one the keys go to. */
export function claimBoard(key: string) {
  const i = onScreen.lastIndexOf(key);
  if (i >= 0) onScreen.splice(i, 1);
  onScreen.push(key);
}

/** Takes a board off screen. */
export function releaseBoard(key: string) {
  const i = onScreen.lastIndexOf(key);
  if (i >= 0) onScreen.splice(i, 1);
}

/** Whether the keys are this board's. */
export const hasKeys = (key: string) => onScreen[onScreen.length - 1] === key;

/** Typing in a field, the terminal or the game: keys are theirs. */
export const typing = (t: EventTarget | null) =>
  !!(t as HTMLElement | null)?.closest?.(
    "input,textarea,select,[contenteditable='true'],.xterm,[role=dialog]",
  );
