# Paperboard

The desktop app. It's a window that draws what panels describe, with [GPUI](https://www.gpui.rs) and [the native half of PaperUI](../../packages/paperui-native). It has no panel code in it: [the server daemon](../daemon) comes with the app, runs the panels, and tells the window what to show.

- `src/shell.rs` is the window: the sidebar, tabs and the open panel.
- `src/daemon.rs` talks to the daemon.
- `src/update.rs` updates the app itself.

`bun run app` from the root of the repo builds everything and opens it, with its data in `target/try`.
