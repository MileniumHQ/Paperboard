// How big a picture is drawn in its frame, for whoever puts something right
// above it: null while there is none.
import { createContext } from "solid-js";

export interface PictureFit {
    width: number;
    height: number;
    /** the height of the frame it is centred in */
    frame: number;
    /** whether it eases to that size, as a zoom button's press does */
    eased: boolean;
}

export const PictureFitContext = createContext<(fit: PictureFit | null) => void>(() => {});
