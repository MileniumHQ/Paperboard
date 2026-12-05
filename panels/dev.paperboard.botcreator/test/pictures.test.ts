// A page never loads a picture someone else chose: the service fetches
// avatars and server icons from Discord's CDN, and only from there, and hands
// the page the bytes. Everything else is refused with the reason.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { botPicture } from "../src/pictures";
import { useFakeDiscord } from "./helpers/session";

// the loopback Discord needs the suite's daemon, built and started in its beforeAll: longer than bun's 5 s default
setDefaultTimeout(60_000);

const discord = useFakeDiscord();
const cdn = () => `${new URL(discord().api).origin}/cdn`;

describe("a picture from Discord's CDN", () => {
    test("anything that isn't one is refused, and never fetched off the CDN", async () => {
        const before = discord().pictures.length;
        await expect(botPicture("http://127.0.0.1:1/cdn/avatars/1/a.png")).rejects.toThrow("only shows pictures from Discord and Slack");
        await expect(botPicture(`${new URL(discord().api).origin}/api/v10/users/@me`)).rejects.toThrow("only shows pictures from Discord and Slack");
        await expect(botPicture("not an address")).rejects.toThrow("isn't a picture's address");
        expect(discord().pictures.length).toBe(before);

        // a redirect isn't followed, wherever it points
        discord().cdnAnswers.set("/cdn/moved.png", () => new Response(null, { status: 302, headers: { location: `${cdn()}/avatars/1/a.png` } }));
        await expect(botPicture(`${cdn()}/moved.png`)).rejects.toThrow("redirected more than 0 times");

        discord().cdnAnswers.set("/cdn/page.png", () => new Response("<script>", { headers: { "content-type": "text/html" } }));
        await expect(botPicture(`${cdn()}/page.png`)).rejects.toThrow("sent text/html where a picture should be, and it isn't one");

        discord().cdnAnswers.set("/cdn/huge.png", () => new Response(new Uint8Array(1024 * 1024 + 1), { headers: { "content-type": "image/png" } }));
        await expect(botPicture(`${cdn()}/huge.png`)).rejects.toThrow("is over 1 MB");

        // a refused fetch isn't kept: once the CDN has the picture, it shows
        discord().cdnAnswers.delete("/cdn/huge.png");
        expect(await botPicture(`${cdn()}/huge.png`)).toMatch(/^data:image\/png;base64,/);
    });
});
