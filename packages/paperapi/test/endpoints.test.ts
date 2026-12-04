import { describe, expect, test } from "bun:test";
import { endpointUrl, resolveEndpoint, validateEndpointDeclarations, validateEndpointOverrides, withEndpoint } from "../src/endpointManifest";

describe("a manifest's endpoints", () => {
    test("are kept as base URLs, without a trailing slash", () => {
        expect(validateEndpointDeclarations({ modrinth: { name: "Modrinth", url: "https://api.modrinth.com/v2/" } })).toEqual({
            modrinth: { name: "Modrinth", url: "https://api.modrinth.com/v2" },
        });
        expect(validateEndpointDeclarations(undefined)).toEqual({});
    });

    test("an id is only what is declared, never what every object has", () => {
        const declared = validateEndpointDeclarations({ api: { name: "API", url: "https://api.example.com" } });
        for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
            expect(() => resolveEndpoint(declared, {}, "test.panel", id)).toThrow(`declares no endpoint "${id}"`);
        }
        expect(resolveEndpoint(declared, {}, "constructor", "api")).toBe("https://api.example.com");
    });

    test("take http:// only on this computer: an update or a panel could be swapped on the way", () => {
        for (const url of ["http://mirror.example.com", "http://192.168.1.5:8080", "http://127.example.com"]) {
            expect(() => endpointUrl(url)).toThrow("Only this computer may use http://");
        }
        expect(endpointUrl("http://127.0.0.1:4000/registry/")).toBe("http://127.0.0.1:4000/registry");
        expect(endpointUrl("http://localhost:4000")).toBe("http://localhost:4000");
        expect(endpointUrl("http://[::1]:4000")).toBe("http://[::1]:4000");
    });

    test("refuse what isn't a base URL, or a declaration that isn't one", () => {
        for (const url of ["ftp://example.com", "https://user:pw@example.com", "https://example.com/?q=1", "https://example.com/#x", "example.com", ""]) {
            expect(() => endpointUrl(url)).toThrow();
        }
        expect(() => validateEndpointDeclarations({ Bad_Id: { name: "X", url: "https://example.com" } })).toThrow(/endpoint id/);
        expect(() => validateEndpointDeclarations({ api: { url: "https://example.com" } })).toThrow(/name/);
        expect(() => validateEndpointDeclarations({ api: { name: "API", url: "javascript:alert(1)" } })).toThrow(/endpoints.api.url/);
        expect(() => validateEndpointDeclarations([])).toThrow();
    });
});

describe("changed endpoints", () => {
    const declared = { api: { name: "API", url: "https://example.com" } };

    test("win over the manifest, and going back to the default keeps nothing", () => {
        const changed = withEndpoint({}, "test.panel", "api", "https://mirror.local:8080", "https://example.com");
        expect(resolveEndpoint(declared, changed, "test.panel", "api")).toBe("https://mirror.local:8080");
        expect(resolveEndpoint(declared, changed, "other.panel", "api")).toBe("https://example.com");
        expect(withEndpoint(changed, "test.panel", "api", null, "https://example.com")).toEqual({});
        expect(withEndpoint(changed, "test.panel", "api", "https://example.com", "https://example.com")).toEqual({});
    });

    test("an endpoint nobody declared is an error, not a guess", () => {
        expect(() => resolveEndpoint(declared, {}, "test.panel", "other")).toThrow(/declares no endpoint "other"/);
    });

    test("a file with a value that isn't a URL is refused whole", () => {
        expect(() => validateEndpointOverrides({ "test.panel": { api: "not a url" } })).toThrow();
        expect(validateEndpointOverrides({ "test.panel": {} })).toEqual({});
    });
});
