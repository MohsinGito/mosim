/** Timeline mix modes: the low bits are a {@link MixFrom}, {@link HOLD} is a flag. */
export const CURRENT = 0;
export const SETUP = 1;
export const FIRST = 2;
export const MODE = 3;
export const HOLD = 4;

/** {@link Slot.attachmentState} offsets from {@link AnimationState.unkeyedState}. */
export const ATTACH_SETUP = 1;
export const ATTACH_RETAIN = 2;
