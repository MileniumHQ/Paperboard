// The city a photo's coordinates give, and what it's called in each language,
// read from the file the panel ships (src/lib/cities.bin).
import { describe, expect, test } from "bun:test";
import { describeCities, nearestCity, type CityLanguage } from "../src/lib/cities";

const at = (latitude: number, longitude: number, language: CityLanguage = "en") => {
    const id = nearestCity(latitude, longitude);
    return id === null ? null : describeCities([id], language)[0]!;
};

describe("cities", () => {
    test("a photo says the city people would say: not a part of it, not a bigger one far off", () => {
        expect(at(40.758, -73.9855)?.name).toBe("New York");
        expect(at(40.744, -74.0324)?.name).toBe("Hoboken");
        expect(at(35.6595, 139.7005)?.name).toBe("Tokyo");
        expect(at(48.8584, 2.2945)?.name).toBe("Paris");
        expect(at(48.8049, 2.1204)?.name).toBe("Versailles");
        expect(at(45.55, -73.58)?.name).toBe("Montreal");
        expect(at(43.9116, 5.2001)?.name).toBe("Gordes");
        expect(at(37.7456, -119.5936)?.name).toBe("Yosemite Valley");
    });

    test("none is near in the open sea or at a pole, and the 180th line is no edge", () => {
        expect(at(0, -160)).toBeNull();
        expect(at(90, 0)).toBeNull();
        expect(at(-90, 180)).toBeNull();
        // west of the line, with the city 44 km away on its other side
        expect(at(66.32, 179.9)?.name).toBe("Egvekinot");
    });

    test("names and regions come in the language, with the other spellings to search for", () => {
        const london = at(51.5007, -0.1246, "fr")!;
        expect(london).toMatchObject({ name: "Londres", region: "Angleterre", country: "GB", also: ["London"] });
        expect(at(40.758, -73.9855, "es")?.name).toBe("Nueva York");
        const cologne = at(50.9413, 6.9583, "es")!;
        expect(cologne.name).toBe("Colonia");
        expect(cologne.also.sort()).toEqual(["Cologne", "Koln", "Köln"]);
    });

    test("a place that isn't one, or a city there isn't, is an error", () => {
        expect(() => nearestCity(91, 0)).toThrow(RangeError);
        expect(() => nearestCity(NaN, 0)).toThrow(RangeError);
        expect(() => describeCities([1], "en")).toThrow();
    });
});
