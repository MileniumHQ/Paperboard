import type { MapDimension, RegionCoord } from "../core/map";
import type { ServerCalls } from "./api";
import { t } from "../lang";

export interface MapDimensionRegions {
    dimension: MapDimension;
    regions: RegionCoord[];
    /** the generated chunks' extent in blocks; max is the first block past the last chunk */
    terrain: { minX: number; minZ: number; maxX: number; maxZ: number };
}

export interface MapRegionsResult {
    levelName: string;
    dimensions: MapDimensionRegions[];
}

export interface RenderedTile {
    /** the tile's image; null when the `since` that was sent is still this tile */
    dataUrl: string | null;
    /** changes when the region file does */
    version: number;
    dimension: MapDimension;
    rx: number;
    rz: number;
}

export async function listMapRegions(calls: ServerCalls): Promise<MapRegionsResult> {
    const result = await calls.listMapRegions();
    // the service and this UI ship together; an unrecognized shape is a
    // failure, not "no terrain" — coercing it to empty hid real errors
    if (!result || !Array.isArray(result.dimensions)) {
        throw new Error(t("lib.map.unrecognizedListing"));
    }
    return {
        levelName: result.levelName ?? "",
        dimensions: result.dimensions,
    };
}
