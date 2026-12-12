# __PANEL_NAME__

__PANEL_DESC__

A [Paperboard](https://paperboard.dev) panel, built with SolidJS and PaperUI.

## Run it

```sh
bun install          # the panel's dependencies
bun run build        # typecheck, then the page, widget and service bundles
bunx paperapi link   # Paperboard runs the panel from this folder
```

After a change, run `bun run build` again, then `bunx paperapi restart` (or
restart the panel from its menu in Paperboard) to run the new build.

## When something is off

- `bunx paperapi doctor` checks the manifest, the build, the link and that
  Paperboard is running, and says what to run for anything that is not right.
- `bunx paperapi monitor --panel __PANEL_ID__` shows every call the panel
  makes and receives as it happens: how long it took and how it went.
<!-- @if service -->
- `bunx paperapi call __PANEL_ID__ greet '"Ada"'` runs one of the service's
  calls from the terminal, `bunx paperapi call __PANEL_ID__ command.greet
  '{"name":"Ada"}'` runs one of its blocks, and `bunx paperapi call
  __PANEL_ID__` lists its blocks.
<!-- @endif -->
- `bun test` runs the unit tests.

The guides for building panels are at <https://paperboard.dev/docs/developers/>.

## What is here

- `manifest.json` names the panel and points at what the build makes.
- `src/App.tsx` is the panel's menu and pages, in `src/pages/`.
- `lang/en.jsonc` holds every word the panel shows; the code shows them with `t("key")` from `src/lang.ts`. See
  <https://paperboard.dev/docs/paperapi/apis/strings/>.
- `src/panel.ts` holds what the page, the service and the widget share.
<!-- @if service -->
- `src/service.ts` is the background service. Its calls are what the
  panel's own page asks it, its blocks are what the Blocks panel and other
  panels can use, and its state is what every window mirrors.
<!-- @endif -->
<!-- @if widget -->
- `src/widget.tsx` is the Home widget declared under `widgets` in the manifest.
<!-- @endif -->
<!-- @if store -->
- `store/about.md` is the long description on the panel's library page.
<!-- @endif -->
- `test/hermetic.ts` keeps the tests off the network and off your real
  Paperboard data.

Before you publish, add `branding/icon.png` and point the manifest's `icon` at
it, and add screenshots to `store`.
