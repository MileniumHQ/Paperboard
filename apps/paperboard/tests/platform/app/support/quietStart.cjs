// Loaded with --require into a start the test makes without the harness
// (support/harness.cjs needs the test's socket, which a relaunched start
// would carry along): windows stay hidden, and each process writes its pid
// into PB_TEST_PIDS, so the test can stop what a relaunch started.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { BrowserWindow } = require("electron");

const dir = process.env.PB_TEST_PIDS;
if (!dir) throw new Error("PB_TEST_PIDS is not set");
fs.writeFileSync(path.join(dir, String(process.pid)), "");
for (const method of ["show", "showInactive", "focus"]) {
    BrowserWindow.prototype[method] = function () {
        // hidden, never shown: pages still render
    };
}
