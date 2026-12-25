# Releases

What a release has, how it's made, and how it reaches people who have an older one. The files, their names and where
they're got from are v0.5's, so that its app and its server update to this one by themselves.

## Making one

1. Set `version` in [`Cargo.toml`](../Cargo.toml) to three numbers, and that of each panel that changed in its
   `manifest.json`. `-exp` and the like are refused: updates only compare numbers.
2. `bun scripts/publish/publish.ts`, **Publish binaries**. It starts the release workflow, hashes what that leaves on a
   draft release, asks once more, then signs, makes it public, and moves what "latest" is.

It needs a commit on `main` that the whole gate passed, the release key at `~/.config/paperboard/release-signing.pem`, and
the app keys as Actions secrets. Without any of them it stops before it has built or published something.
Paperboard Cloud is only in it with the Actions variables `PAPERBOARD_CLOUD_URL` and `PAPERBOARD_CLOUD_APP_URL`.

**Build binaries** in the same menu makes all files for the computer it runs on, in `target/release-files`, and publishes
nothing. On Linux those need that computer's glibc.

## What's in it

| | Linux x64, arm64 | macOS x64, arm64 | Windows x64 |
| --- | --- | --- | --- |
| App, with Papercrane in it | `.AppImage`, `.deb`, `.rpm` | `.zip` | `-setup.exe`, `.msi` |
| Papercrane alone | `crane-<target>.tar.gz` | the same | `.zip` |
| Each panel | `panel-<id>-<target>.tar.gz` | the same | the same |

- [`scripts/publish/native.ts`](../../scripts/publish/native.ts) builds and packs it on each target's own runner. Nothing is
  cross-compiled.
- **electron-builder** still makes the Linux and Windows packages, from a folder with the finished programs. It has no Electron
  in it then. A package takes the place of an older one by its ID, upgrade code, names and scripts, and these come from it.
  The Mac's app is put together by hand, since electron-builder only signs what it made itself.
- **The AppImage** has AppImage's static runtime, which electron-builder calls beta. With the default one it takes 387 ms to its first frame
  instead of 176, and needs FUSE 2, which newer systems lack.
- **glibc 2.28** is the oldest that the Linux programs start with: RHEL 8, Debian 10, Ubuntu 20.04. They're built in PyPA's
  `manylinux_2_28` image for that, and the build stops if one asks for more. v0.5's server started with 2.17. That wasn't tried again, as
  RHEL 7 and the image for it get no updates anymore.
- **Windows** programs bring their C runtime, so nothing has to be installed first.
- **The profile** is full LTO with one codegen unit. It starts as fast as thin LTO and is 5% smaller. `panic = "abort"` isn't
  possible: Papercrane goes on when a picture or a request makes a library panic.

`nativeSmoke.ts` then runs those files on their target as someone who downloaded them would: versions, signatures, the server and its page, the
app and its window, and the MSI installed and removed. The whole script has a data folder of its own, so it never
reaches an installed Paperboard.

## How it updates

| What | Read by | Checked with |
| --- | --- | --- |
| `pb/latest*.yml` | v0.5's app, and `papercrane update-app` | SHA-512; ours the release key too |
| `crane/index.json` | servers without a window | the release key |
| `/package/<id>.json` | the library and panel updates | the release key |

- **The feed is JSON**, which every YAML reader takes. Each file has a `signature`, which v0.5 doesn't look at, and the deb and rpm
  come after the AppImage, where v0.5's updater doesn't take them for its own.
- **The app** looks 10 seconds after it starts, and every 6 hours. `papercrane update-app` gets the file, and `app/src/update.rs` puts it in
  place: when someone chooses that, or as the app quits. An AppImage or a Mac's app is asked for its version before it takes the
  old one's place, so one that doesn't start is never installed.
- **deb and rpm** are installed with the system's own tool, which asks for a password, so never while quitting. Without
  such a tool, or from an MSI or someone else's package, there's only a notice. `resources/package-type` says which one it is.
- **From v0.5 on a Mac** nobody gets here without a download by hand: its updater refuses every new version, as it has no Developer ID
  (finding 102). It says so in its dialog, whose "Download manually" leads to this one.
- **Panels** go out with the app's release. One whose version is published already keeps the files it has.

To try it without publishing, put `{"paperboard":{"downloads":"http://127.0.0.1:<port>/pb"}}` in `local/endpoints.json` of a throwaway
`PAPERBOARD_DIR`, and a key of your own in `PAPERBOARD_RELEASE_PUBLIC_KEY`. `tools/update.test.ts` does this with the real feed.

## CI

`bun run gate native` checks format, clippy and tests, builds the page, and reads a release's feed with Papercrane. `gate.yml` runs it
on all five targets. `rust-toolchain.toml` says which Rust. The release workflow caches no compiled code.

## Switching `main` over

v0.5's build is still in the repository, unused. When v0.5 goes:

1. Move `apps/paperboard/build` and `resources/icon.png` (icons), `apps/daemon/src/branding` (its icons are in Windows' programs) and the place of `.env.local` into `native`, and change the paths
   in `native.ts`, both `build.rs` and `online/build.rs`.
2. Remove `scripts/publish/binaries.ts`, `releaseSmoke.ts` and `scripts/build`, and from `publishLib.test.ts` the
   test that reads the feed with v0.5's updater, once nobody updates from v0.5 anymore.
3. Take `daemon`, `paperboard`, the panels and `platform` out of the gate, and Go and Electron out of `gate.yml`.
4. In the docs, **Downloads and updates** on the security page says that app updates aren't checked with the release key. They are now.
