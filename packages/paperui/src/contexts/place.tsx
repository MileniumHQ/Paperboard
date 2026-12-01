import { createContext, useContext, type ParentProps } from "solid-js";

/**
 * Where a place is: in the page ("trail"), in a dialog, whose places Back
 * leaves but the trail doesn't name ("dialog"), or in a closed page ("closed").
 */
export type PlaceScope = "trail" | "dialog" | "closed";
export const PlaceScopeContext = createContext((): PlaceScope => "trail");

/** the slide pages a place is inside, outermost first */
export const PlacePagesContext = createContext<readonly symbol[]>([]);

/**
 * The places inside are where the person is only while `open`: around a page
 * that stays mounted once left, while it slides away. PaperSlidePage has its own.
 */
export function PaperPlaceScope(props: ParentProps<{ open: boolean }>) {
    const outer = useContext(PlaceScopeContext);
    return <PlaceScopeContext.Provider value={() => (props.open ? outer() : "closed")}>{props.children}</PlaceScopeContext.Provider>;
}
