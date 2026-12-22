// The decoders' WebAssembly, which Bun gives as the path of a file.
declare module "*.wasm" {
    const file: string;
    export default file;
}

// The cities photos are placed in (lib/cities.ts), given the same way.
declare module "*.bin" {
    const file: string;
    export default file;
}

declare module "libheif-js/libheif-wasm/libheif.js" {
    interface HeifPixels {
        data: Uint8ClampedArray<ArrayBuffer>;
        width: number;
        height: number;
    }
    interface HeifImage {
        get_width(): number;
        get_height(): number;
        display(into: HeifPixels, done: (drawn: HeifPixels | null) => void): void;
        free(): void;
    }
    export interface HeifLibrary {
        HeifDecoder: new () => { decode(data: Uint8Array): HeifImage[] };
    }
    export default function libheif(options: { wasmBinary: Uint8Array }): HeifLibrary;
}
