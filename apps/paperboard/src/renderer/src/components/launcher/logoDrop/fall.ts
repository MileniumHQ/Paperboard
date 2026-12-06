import { FRAME_HEIGHT, GROUND_Y, HANDOFF_SPEED } from "./scene";

/** how fast the logo falls, in the video's units a second squared */
const GRAVITY = 2600;
/** the camera follows a little slower than the logo falls, so the logo sinks down the screen: past
    the launcher, Home and a screen of nothing before it lands, about 3 seconds */
const FOLLOW = 0.94;
/** how long the camera takes to catch the logo's pace */
const CATCH_UP = 0.2;
const STEP = 1 / 1000;

export interface Fall {
    /** when the camera starts after the logo, in seconds */
    following: number;
    /** when the logo lands and the video's camera takes over, in seconds */
    landing: number;
    /** where the logo's middle is down the screen, in pixels */
    logoY: (t: number) => number;
    /** how far the camera has gone down, in pixels */
    cameraY: (t: number) => number;
}

/**
 * The logo's fall from the launcher: down to the middle of the screen, then
 * with the camera after it, a little slower, until the logo is where the
 * video's player lands and the camera is going the video's speed.
 */
export function planFall(startY: number, height: number): Fall {
    const scale = height / FRAME_HEIGHT;
    const gravity = GRAVITY * scale;
    const top = (HANDOFF_SPEED / FOLLOW) * scale;
    const middle = height / 2;
    const ground = GROUND_Y * scale;
    const fallen = [0];
    const followed = [0];
    let speed = 0;
    let drop = 0;
    let camera = 0;
    let following: number | undefined = startY >= middle ? 0 : undefined;
    let t = 0;
    while (startY + drop - camera < ground) {
        t += STEP;
        speed = Math.min(speed + gravity * STEP, top);
        drop += speed * STEP;
        if (following === undefined && startY + drop >= middle) following = t;
        if (following !== undefined) {
            const caught = Math.min((t - following) / CATCH_UP, 1);
            camera += FOLLOW * speed * caught * caught * (3 - 2 * caught) * STEP;
        }
        fallen.push(drop);
        followed.push(camera);
    }
    const at = (samples: number[], time: number) => {
        const i = Math.min(Math.max(time / STEP, 0), samples.length - 1);
        const below = Math.floor(i);
        const above = Math.min(below + 1, samples.length - 1);
        return samples[below] + (samples[above] - samples[below]) * (i - below);
    };
    return {
        following: following ?? t,
        landing: t,
        logoY: (time) => startY + at(fallen, time) - at(followed, time),
        cameraY: (time) => at(followed, time),
    };
}
