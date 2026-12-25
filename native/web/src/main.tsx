import { socketTo } from "./link";
import { show } from "./shell";

const PASS = "pass";

/** The pass comes behind the address's #, which no server sees, and is taken out of the address bar. */
function takePass(): string {
    const given = location.hash.slice(1);
    if (given) {
        sessionStorage.setItem(PASS, given);
        history.replaceState(null, "", location.pathname);
    }
    return sessionStorage.getItem(PASS) ?? "";
}

const root = document.getElementById("app");
if (!root) throw new Error("the page has no #app");
const leave = () => {
    sessionStorage.removeItem(PASS);
    location.reload();
};
show({ opens: socketTo(`${location.origin.replace("http", "ws")}/connect`), pass: takePass(), leave }, root);
