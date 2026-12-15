import { createContext, useContext, type Accessor } from "solid-js";
import type { PaperButtonSize } from "../PaperButton";

/** What a PaperButtonGroup tells the buttons in it: they are its segments, at its size. */
export interface PaperButtonGroupContextValue {
    size: Accessor<PaperButtonSize>;
}

export const PaperButtonGroupContext = createContext<PaperButtonGroupContextValue>();

/** The group a button sits in, or undefined. */
export const usePaperButtonGroup = () => useContext(PaperButtonGroupContext);
