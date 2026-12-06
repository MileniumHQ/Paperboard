// The page scripts/render-worlds.mjs draws the worlds' stills in.
import { STILLS, renderStill } from "../../src/site/learn/world/stills";

Object.assign(window, {
    renderWorld(name: string, block: number) {
        const still = STILLS.find((known) => known.name === name);
        if (!still) throw new Error(`render: no world still named ${name}`);
        return renderStill(document.createElement("canvas"), still, block);
    },
});
