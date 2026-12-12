import { afterEach, describe, expect, test } from "vitest";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { formatByteProgress, formatBytes } from "../utils/bytes";

afterEach(() => setLanguage("en"));

describe("sizes", () => {
    test("read the way people read them", () => {
        expect(formatBytes(820)).toBe("820 bytes");
        expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.5 GB");
        expect(formatBytes(1023.6 * 1024)).toBe("1 MB");
        expect(formatByteProgress(5.6 * 1024 ** 3, 6 * 1024 ** 3)).toBe("5.6 / 6 GB");
    });

    test("are written the language's way", () => {
        setLanguage("fr-CA");
        expect(formatBytes(2.8 * 1024 ** 4)).toBe("2,8 To");
        expect(formatBytes(1500 * 1024)).toBe("1,5 Mo");
        expect(formatBytes(612 * 1024 ** 3)).toBe("612 Go");
    });
});
