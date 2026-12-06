// The worlds' one WebGL 1 program (renderer.ts), with no extensions, so it
// runs the same on every engine. In the vertex shader the ground turns about
// its centre, tilts back, and is seen in perspective from a point `u_dist`
// in front of the screen, as CSS's rotateZ, rotateX and perspective would
// place it. Units are CSS pixels with y down until the clip space at the end.

import { cellRect, MATERIAL } from "./mesh";

// the head's disc is the atlas's first picture
const [PAD, , INNER] = cellRect(0).map((n) => n.toFixed(6));

export const VERTEX = `
attribute vec3 a_pos;
attribute vec3 a_origin;
attribute vec2 a_offset;
attribute vec3 a_color;
attribute vec2 a_uv;
attribute float a_material;
attribute float a_aux;
// scale, lift (blocks) and the build's grey, per frame
attribute vec3 a_motion;

uniform vec2 u_ground;
uniform vec2 u_turn;
uniform vec2 u_tilt;
uniform float u_block;
uniform float u_dist;
uniform vec2 u_origin;
uniform vec2 u_shift;
uniform vec2 u_half;
uniform vec2 u_depth;

varying vec3 v_color;
varying vec2 v_uv;
varying float v_material;
varying float v_aux;
varying float v_paint;

void main() {
    float scale = a_motion.x;
    vec3 p = a_origin + (a_pos - a_origin + vec3(0.0, 0.0, a_motion.y)) * scale;
    vec3 g = vec3(p.xy - u_ground, p.z) * u_block;
    // rotateZ, then rotateX, as CSS turns them
    vec3 r = vec3(g.x * u_turn.x - g.y * u_turn.y, g.x * u_turn.y + g.y * u_turn.x, g.z);
    vec3 v = vec3(r.x, r.y * u_tilt.x - r.z * u_tilt.y, r.y * u_tilt.y + r.z * u_tilt.x);
    v.xy += vec2(a_offset.x, -a_offset.y) * scale * u_block + u_shift;
    float w = u_dist - v.z;
    vec2 screen = v.xy * u_dist + u_origin * w;
    float near = u_depth.x;
    float far = u_depth.y;
    gl_Position = vec4(screen.x / u_half.x, -screen.y / u_half.y, ((far + near) * w - 2.0 * far * near) / (far - near), w);
    v_color = a_color;
    v_uv = a_uv;
    v_material = a_material;
    v_aux = a_aux;
    v_paint = a_motion.z;
}
`;

// Every edge drawn here is smoothed over about a device pixel, from
// u_px (device pixels per block), since WebGL 1 has no derivatives.
export const FRAGMENT = `
precision mediump float;

uniform sampler2D u_atlas;
uniform float u_px;

varying vec3 v_color;
varying vec2 v_uv;
varying float v_material;
varying float v_aux;
varying float v_paint;

const vec3 DIRT = vec3(0.788, 0.475, 0.180);
const vec3 DIRT_DEEP = vec3(0.541, 0.290, 0.110);
const vec3 GRASS = vec3(0.361, 0.749, 0.235);
const vec3 GRASS_LIGHT = vec3(0.545, 0.863, 0.353);
const vec3 GRASS_DARK = vec3(0.227, 0.561, 0.165);

// how much of a pixel lies inside, from its distance in (positive) and pixels per unit
float inside(float distance, float px) {
    return clamp(distance * px + 0.5, 0.0, 1.0);
}

// one axis of the dirt's checkerboard, four squares to a block: 1 in the odd squares
float odd(float a, float px) {
    float t = fract(a * 2.0);
    float d = abs(fract(t - 0.25) - 0.5);
    return inside((0.25 - d) * 0.5, px);
}

vec3 dirt(vec2 uv) {
    float px = u_px;
    float x = odd(uv.x, px);
    float y = odd(uv.y, px);
    return mix(DIRT_DEEP, DIRT, x + y - 2.0 * x * y);
}

void main() {
    float m = v_material;
    vec4 color = vec4(v_color, 1.0);
    if (m < ${MATERIAL.flat}.5) {
        // flat
    } else if (m < ${MATERIAL.cubes}.5) {
        // each cube's edge, a band either side of its seam
        vec2 d = abs(fract(v_uv + 0.5) - 0.5);
        float seam = inside(0.065 - min(d.x, d.y), u_px * v_aux);
        color.rgb = mix(v_color, v_color * 0.72, seam);
    } else if (m < ${MATERIAL.grassTop}.5) {
        // lit lawn: two spots in each half block
        vec2 t = fract(v_uv * 2.0);
        float px = u_px * 0.5;
        float spot = max(inside(0.089 - length(t - vec2(0.3, 0.3)), px), inside(0.070 - length(t - vec2(0.7, 0.72)), px));
        color.rgb = mix(GRASS, GRASS_LIGHT, spot);
        color.rgb = mix(color.rgb, vec3(v_color.y), v_paint);
    } else if (m < ${MATERIAL.grassSide}.5) {
        vec3 side = dirt(v_uv);
        if (m > ${MATERIAL.dirtSide}.5) {
            // a band of grass over the top, hanging in rounded tufts
            float band = inside(0.32 - v_uv.y, u_px);
            vec2 tuft = vec2((fract(v_uv.x * 4.0) - 0.5) * 0.25, max(v_uv.y - 0.228, 0.0));
            band = max(band, inside(0.162 - length(tuft), u_px));
            side = mix(side, GRASS_DARK, band);
        }
        color.rgb = mix(side, vec3(0.0), v_color.x);
        color.rgb = mix(color.rgb, vec3(v_color.y), v_paint);
    } else if (m < ${MATERIAL.shadow}.5) {
        color = vec4(v_color, 0.38 * max(0.0, 1.0 - length(v_uv)));
    } else if (m < ${MATERIAL.head}.5) {
        // a sphere's shading on its disc, lit from the upper left
        vec2 local = (v_uv - ${PAD}) / ${INNER};
        float t = length(local - vec2(0.36, 0.30)) / 0.9485;
        vec3 lit = mix(v_color, vec3(1.0), 0.4);
        vec3 shaded = mix(v_color, vec3(0.0), 0.2);
        color.rgb = t < 0.42 ? mix(lit, v_color, t / 0.42) : mix(v_color, shaded, (t - 0.42) / 0.58);
        color.a = texture2D(u_atlas, v_uv).a;
    } else {
        // already premultiplied
        gl_FragColor = texture2D(u_atlas, v_uv);
        return;
    }
    gl_FragColor = vec4(color.rgb * color.a, color.a);
}
`;
