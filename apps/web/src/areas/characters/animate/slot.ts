import { createContext, useContext } from "react";

/**
 * The middle of the character's bar: the open move puts its transport there (one spot for play
 * controls, as on Play), through a portal.
 */
export const BarSlot = createContext<HTMLElement | null>(null);

export const useBarSlot = () => useContext(BarSlot);
