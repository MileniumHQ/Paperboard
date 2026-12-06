// Draws a world (mesh.ts) into a canvas with WebGL 1 and no extensions. It
// draws only when asked: a still world is one frame, and a moving one a frame
// per animation frame while it moves.

import { ATLAS_CELLS, buildMesh, CELL_PAD, CELL_PX, EYE_EXTENT, STRIDE, type Mesh, type Picture } from "./mesh";
import type { Motion } from "./motion";
import { FRAGMENT, VERTEX } from "./shaders";
import type { EyeShape } from "./tworpian";
import type { World } from "./worlds";

/** Where the world sits in its canvas, in CSS pixels. */
export interface View {
    /** the canvas's size */
    width: number;
    height: number;
    /** device pixels per CSS pixel */
    scale: number;
    /** a block's size */
    block: number;
    /** how far in front of the screen the eye is */
    distance: number;
    /** the point straight ahead of the eye, from the canvas's centre (y down) */
    origin: [number, number];
    /** a move after the turn and tilt (y down) */
    shift?: [number, number];
}

const ATTRIBUTES = [
    ["a_pos", 3, 0],
    ["a_origin", 3, 3],
    ["a_offset", 2, 6],
    ["a_color", 3, 8],
    ["a_uv", 2, 11],
    ["a_material", 1, 13],
    ["a_aux", 1, 14],
] as const;

export class WorldRenderer {
    readonly mesh: Mesh;
    private gl: WebGLRenderingContext;
    private program: WebGLProgram;
    private motionBuffer: WebGLBuffer;
    private motionData: Float32Array;
    private uniforms = new Map<string, WebGLUniformLocation | null>();
    private view: View | undefined;

    /** A renderer, or null where the browser can't give the canvas WebGL. */
    static create(canvas: HTMLCanvasElement, world: World, options: { keep?: boolean } = {}): WorldRenderer | null {
        const gl = canvas.getContext("webgl", {
            antialias: true,
            alpha: true,
            premultipliedAlpha: true,
            depth: true,
            // a still keeps its frame to be read back
            preserveDrawingBuffer: options.keep ?? false,
        });
        return gl ? new WorldRenderer(canvas, gl, world) : null;
    }

    private constructor(
        private canvas: HTMLCanvasElement,
        gl: WebGLRenderingContext,
        readonly world: World,
    ) {
        this.gl = gl;
        this.mesh = buildMesh(world);
        this.program = link(gl);
        gl.useProgram(this.program);

        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.mesh.vertices, gl.STATIC_DRAW);
        for (const [name, size, offset] of ATTRIBUTES) {
            const location = gl.getAttribLocation(this.program, name);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
        }

        const motionBuffer = gl.createBuffer();
        if (!motionBuffer) throw new Error("paperdocs: no buffer for the world's motion");
        this.motionBuffer = motionBuffer;
        this.motionData = new Float32Array(this.mesh.owners.length * 3);
        gl.bindBuffer(gl.ARRAY_BUFFER, motionBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.motionData, gl.DYNAMIC_DRAW);
        const motion = gl.getAttribLocation(this.program, "a_motion");
        gl.enableVertexAttribArray(motion);
        gl.vertexAttribPointer(motion, 3, gl.FLOAT, false, 0, 0);

        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paintAtlas(this.mesh.pictures));
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.uniform1i(this.uniform("u_atlas"), 0);

        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.clearColor(0, 0, 0, 0);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.cullFace(gl.BACK);

        const ground = world.ground ?? { width: 0, depth: 0 };
        gl.uniform2f(this.uniform("u_ground"), ground.width / 2, ground.depth / 2);
        const tilt = (world.tilt * Math.PI) / 180;
        gl.uniform2f(this.uniform("u_tilt"), Math.cos(tilt), Math.sin(tilt));
    }

    private uniform(name: string) {
        if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
        return this.uniforms.get(name) ?? null;
    }

    /** Sizes the canvas and places the world in it. */
    setView(view: View) {
        const { gl, canvas } = this;
        this.view = view;
        canvas.width = Math.max(1, Math.round(view.width * view.scale));
        canvas.height = Math.max(1, Math.round(view.height * view.scale));
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform1f(this.uniform("u_block"), view.block);
        gl.uniform1f(this.uniform("u_dist"), view.distance);
        gl.uniform2f(this.uniform("u_origin"), view.origin[0], view.origin[1]);
        gl.uniform2f(this.uniform("u_shift"), ...(view.shift ?? [0, 0]));
        gl.uniform2f(this.uniform("u_half"), view.width / 2, view.height / 2);
        // nothing stands more than this far from the ground's centre
        const reach = view.block * Math.max(8, Math.hypot(this.world.ground?.width ?? 0, this.world.ground?.depth ?? 0));
        gl.uniform2f(this.uniform("u_depth"), Math.max(1, view.distance - reach), view.distance + reach);
        gl.uniform1f(this.uniform("u_px"), view.block * view.scale);
    }

    /** Draws a frame: the world turned `turn` degrees, each owner where `motions` puts it. */
    draw(turn: number, motions: Motion[]) {
        const { gl, mesh, view } = this;
        if (!view) throw new Error("paperdocs: a world drew before it had a view");
        for (let i = 0; i < mesh.owners.length; i++) {
            const motion = motions[mesh.owners[i]];
            this.motionData[i * 3] = motion[0];
            this.motionData[i * 3 + 1] = motion[1];
            this.motionData[i * 3 + 2] = motion[2];
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.motionBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.motionData);

        const angle = (turn * Math.PI) / 180;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        gl.uniform2f(this.uniform("u_turn"), cos, sin);

        // the last frame left depth writes off, and clear honours them
        gl.depthMask(true);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.BLEND);
        gl.drawArrays(gl.TRIANGLES, mesh.solid.first, mesh.solid.count);

        // the shadows, then each head with its eyes and bow, farthest first, over what is drawn
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, mesh.shadow.first, mesh.shadow.count);
        gl.enable(gl.CULL_FACE);
        const ground = this.world.ground ?? { width: 0, depth: 0 };
        const tilt = (this.world.tilt * Math.PI) / 180;
        // how near the reader each head is (the view's z, up to a constant)
        const near = (p: number[]) => {
            const x = p[0] - ground.width / 2;
            const y = p[1] - ground.depth / 2;
            return (x * sin + y * cos) * Math.sin(tilt) + p[2] * Math.cos(tilt);
        };
        const figures = [...mesh.figures].sort((a, b) => near(a.head) - near(b.head));
        for (const figure of figures) gl.drawArrays(gl.TRIANGLES, figure.first, figure.count);
        gl.disable(gl.CULL_FACE);
    }
}

function link(gl: WebGLRenderingContext): WebGLProgram {
    const program = gl.createProgram();
    if (!program) throw new Error("paperdocs: WebGL gave no program");
    for (const [type, source] of [
        [gl.VERTEX_SHADER, VERTEX],
        [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
        const shader = gl.createShader(type);
        if (!shader) throw new Error("paperdocs: WebGL gave no shader");
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
            throw new Error(`paperdocs: a world shader failed: ${gl.getShaderInfoLog(shader)}`);
        }
        gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`paperdocs: the world program failed: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
}

// ─── the atlas ──────────────────────────────────────────────────────────────

// the eye's glint, up and to the right of its centre, as the 3D model's
const GLINT = { x: 0.32, y: 0.49, rx: 0.2, ry: 0.32, angle: -0.44 };

/** Paints each picture into its cell of the atlas, inside its margin. */
function paintAtlas(pictures: Picture[]): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = CELL_PX * ATLAS_CELLS;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("paperdocs: no 2D canvas for the world's pictures");
    const inner = CELL_PX - 2 * CELL_PAD;
    pictures.forEach((picture, index) => {
        context.save();
        // each picture draws in a box from -1 to 1 across its cell's inside
        context.translate((index % ATLAS_CELLS) * CELL_PX + CELL_PX / 2, Math.floor(index / ATLAS_CELLS) * CELL_PX + CELL_PX / 2);
        context.scale(inner / 2, inner / 2);
        if (picture.kind === "disc") {
            context.beginPath();
            context.arc(0, 0, 1, 0, Math.PI * 2);
            context.fillStyle = "#fff";
            context.fill();
        } else if (picture.kind === "bow") {
            bow(context);
        } else {
            context.scale(1 / EYE_EXTENT, 1 / EYE_EXTENT);
            eye(context, picture.shape, picture.side);
        }
        context.restore();
    });
    return canvas;
}

/** Pxl's bow, two loops and a knot, from -1 to 1 across and -0.6 to 0.6 down. */
function bow(context: CanvasRenderingContext2D) {
    const loops = new Path2D("M0 0 L-0.95 -0.5 Q-1.08 0 -0.95 0.5 Z M0 0 L0.95 -0.5 Q1.08 0 0.95 0.5 Z");
    context.fillStyle = "#ff418f";
    context.fill(loops);
    context.fillStyle = "rgba(0, 0, 0, 0.14)";
    context.fill(new Path2D("M0 0 L0.95 0.5 Q1.08 0 0.95 -0.5 L0.6 -0.3 Z"));
    context.beginPath();
    context.ellipse(0, 0, 0.19, 0.23, 0, 0, Math.PI * 2);
    context.fillStyle = "#e8327c";
    context.fill();
}

/** One eye in its patch, as the 3D model draws it: an ellipse cut by its lids, with its glint. y is down. */
function eye(context: CanvasRenderingContext2D, shape: EyeShape, side: -1 | 1) {
    const p = { open: 1, wide: 1, size: 1, upperLid: 3, upperTilt: 0, lowerLid: -3, lowerTilt: 0, gazeX: 0, gazeY: 0, ...shape };
    const rx = p.wide * p.size;
    const ry = 1.15 * p.open * p.size;
    const line = (lid: number, tilt: number, x: number) => -(lid * p.size + tilt * x * side);
    const e = EYE_EXTENT;
    context.beginPath();
    context.moveTo(-e, line(p.upperLid, p.upperTilt, -e));
    context.lineTo(e, line(p.upperLid, p.upperTilt, e));
    context.lineTo(e, line(p.lowerLid, p.lowerTilt, e));
    context.lineTo(-e, line(p.lowerLid, p.lowerTilt, -e));
    context.closePath();
    context.clip();
    context.beginPath();
    context.ellipse(p.gazeX, -p.gazeY, rx, ry, 0, 0, Math.PI * 2);
    context.fillStyle = "#040404";
    context.fill();
    context.clip();
    context.beginPath();
    context.ellipse(p.gazeX + GLINT.x * rx, -(p.gazeY + GLINT.y * ry), GLINT.rx * p.size, GLINT.ry * p.size, -GLINT.angle, 0, Math.PI * 2);
    context.fillStyle = "#fff";
    context.fill();
}
