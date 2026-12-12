import path from "path";
import fs from "fs";
import crypto from "crypto";
import { spawnSync } from "child_process";
import * as tar from "tar";
import { requirePanelId } from "./panelIdentity";
import { WIDGET_ENTRY, validateWidgetDeclarations } from "./widgetManifest";
import { validateEndpointDeclarations } from "./endpointManifest";
import { minPaperboardProblem } from "./minPaperboard";
import { validatePanelLanguages } from "./panelLanguages";

export interface PackOptions {
    targetDir?: string;
    outputDir?: string;
    autoBuild?: boolean;
    /** Progress lines; defaults to the console. */
    log?: (line: string) => void;
}

export interface PackResult {
    id: string;
    name: string;
    version: string;
    description?: string;
    archivePath: string;
    archiveName: string;
    sha256: string;
    sizeBytes: number;
    manifest: any;
}

// packages a panel project into a release archive
export function packPanel(options: PackOptions = {}): PackResult {
    const log = options.log ?? ((line: string) => console.log(line));
    const panelDir = path.resolve(options.targetDir || process.cwd());
    const manifestPath = path.join(panelDir, "manifest.json");

    if (!fs.existsSync(manifestPath)) {
        throw new Error(`manifest.json not found in ${panelDir}`);
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    requirePanelId(manifest.id);
    if (!manifest.name) {
        throw new Error("Panel manifest must specify a 'name'");
    }
    if (!manifest.version) {
        throw new Error(
            `Panel manifest must specify a 'version' (refusing to pack ${manifest.name}); a versionless archive cannot be released`,
        );
    }

    // the daemon refuses a manifest whose floor isn't a plain version
    const floorProblem = minPaperboardProblem(manifest.minPaperboard);
    if (floorProblem) throw new Error(`Panel manifest: ${floorProblem}`);

    // the registry refuses any other value, so the packer does first
    if (manifest.unlisted !== undefined && typeof manifest.unlisted !== "boolean") {
        throw new Error("Panel manifest 'unlisted' must be true or false");
    }

    // the daemon refuses a manifest whose widgets break the rules, so the
    // packer refuses it first instead of releasing a panel nobody can list
    const widgets = validateWidgetDeclarations(manifest.widgets);
    try {
        validateEndpointDeclarations(manifest.endpoints);
        validatePanelLanguages(manifest.languages, widgets);
    } catch (err) {
        throw new Error(`Panel manifest: ${(err as Error).message}`);
    }
    const version = manifest.version;
    const base = manifest.base || "./dist/index.html";
    const baseAbsolutePath = path.resolve(panelDir, base);

    // auto-build when entry is missing
    if (!fs.existsSync(baseAbsolutePath)) {
        if (options.autoBuild !== false) {
            log(`Building ${manifest.id} (bun run build)`);
            // the build's own output goes to stderr: stdout is the caller's
            const buildRes = spawnSync("bun", ["run", "build"], {
                cwd: panelDir,
                stdio: ["inherit", 2, "inherit"],
            });
            if (buildRes.error) throw new Error(`Couldn't run bun run build: ${buildRes.error.message}`);
            if (buildRes.status !== 0) {
                throw new Error(`Build failed with exit code ${buildRes.status}`);
            }
        } else {
            throw new Error(`Panel entry point not found at ${baseAbsolutePath}`);
        }
    }

    // manifest.base says where the panel entry lives; the directory holding
    // it is packed wherever it is, so a base outside dist/ still ships
    const baseDirRel: string | null = (() => {
        const rel = path.relative(panelDir, path.dirname(baseAbsolutePath));
        return rel === "" ? null : rel;
    })();

    // every widget loads from dist/widget.html; declaring widgets without
    // that page would ship tiles that can never load
    if (widgets.length > 0 && !fs.existsSync(path.join(panelDir, "dist", WIDGET_ENTRY))) {
        throw new Error(`manifest declares widgets but dist/${WIDGET_ENTRY} does not exist; build it before packing`);
    }


    const outDir = options.outputDir
        ? path.resolve(options.outputDir)
        : path.join(panelDir, "out");

    if (!fs.existsSync(outDir)) {
        fs.mkdirSync(outDir, { recursive: true });
    }

    const archiveName = `${manifest.id}-${version}.tar.gz`;
    const archivePath = path.join(outDir, archiveName);

    const entriesToPack = ["manifest.json"];

    const addEntry = (entry: string): void => {
        if (!entriesToPack.includes(entry) && fs.existsSync(path.join(panelDir, entry))) {
            entriesToPack.push(entry);
        }
    };

    addEntry(baseDirRel ?? "dist");
    addEntry("dist");
    if (fs.existsSync(path.join(panelDir, "branding"))) addEntry("branding");
    else if (fs.existsSync(path.join(panelDir, "icon.png"))) addEntry("icon.png");

    log(`Archiving ${entriesToPack.join(", ")}`);
    tar.create(
        {
            gzip: true,
            file: archivePath,
            cwd: panelDir,
            sync: true,
        },
        entriesToPack,
    );

    if (!fs.existsSync(archivePath)) {
        throw new Error(`Failed to create tar.gz archive at ${archivePath}`);
    }

    const archiveBuffer = fs.readFileSync(archivePath);
    const sha256 = crypto.createHash("sha256").update(archiveBuffer).digest("hex");
    const sizeBytes = archiveBuffer.length;


    return {
        id: manifest.id,
        name: manifest.name,
        version,
        description: manifest.description,
        archivePath,
        archiveName,
        sha256,
        sizeBytes,
        manifest,
    };
}
