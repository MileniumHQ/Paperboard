# Does the rewrite look like the app?

The rewrite is compared with v0.5, picture beside picture. It should look the same, also where v0.5 is ugly or wrong.
What's wrong in v0.5 is in [paperui-review.md](paperui-review.md) and isn't fixed here.
This is how it was at `70e98dc16`, on 2026-12-24. Bot Creator and Blocks aren't in it.

**Yes** means that I saw no difference but the data in it. **Mostly** means that the differences are named beside it.
A feature that the rewrite doesn't have is left out of the page, not shown as a button that does nothing.

## Everywhere

| What | Same? | What differs, and why |
| --- | --- | --- |
| Colors, type, buttons, cards, lists, fields, menus, notices | Yes | |
| Dialogs | Mostly | The window doesn't blur what's behind one, as GPUI can't. Some lines there break one word earlier. |
| Motion | Mostly | See [status.md](status.md). What's under the pointer fades and what's pressed gives way, as in the browser. In a wizard the last step is gone at once as the next comes in. |
| The bar on top | Mostly | The folder button opens only this computer's folder. |
| Notices of what failed | Yes | |
| Rows of settings | Mostly | 84px high in the window, 83px in the browser. |
| Scrolling | Mostly | The wheel glides, and there's a scroll bar, as in Electron. The bar has no small arrows at its ends. |

On 2026-12-25 each PaperUI component was also read beside its version for the window. What's left of that, in the window:

- Text can't be selected in the preview of a PDF or a Markdown file. Code has no colors there, nor in `PaperCode`.
- Renaming a file under its icon is a field with one line, where v0.5's grows with the name.
- A small picture that couldn't be made shows the symbol of its kind, without the reason.
- "…" in the crumbs on a phone goes to one place instead of a menu of all of them.
- The loader in a row of a list doesn't show how far it is. No panel sends that yet.
- Labels over sections have no space between their letters, as GPUI has none.
- What the window has and v0.5 and browsers don't: tabs and other rows that can be moved fade in, and close the gap that one of them leaves.
  A text that's only shown has colors, numbers and a bar that finds words, which browsers have themselves. "Edit" on Home waits until
  "Settings" is gone, in both.
- Not read yet: the sizes of headings in Markdown, the dialog that picks a file, and the button of `PaperInput`'s pickers.

## Home

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Launcher | Mostly | No account: there is no such feature. A tile is this computer's panel, where v0.5 could show another computer's. |
| Widgets, in the window | Mostly | A widget whose server, bot or command is gone says so in the same way for every panel. No tooltips on a console's lines. Bot Status says why its bot can't be read, without Retry. Dropping files on Drive's opens Drive at once, without "Opening Drive". Cards in the gallery don't grow under the pointer. |
| Widgets, in a browser | Yes | A panel's own widget is drawn while it's dragged, where v0.5 only had its name. |

The launcher was seen in the browser at 1200px and 390px, light and dark, and in the window in both themes. Paperboard's own widgets were seen in the window at 1100px, in dark and once in light, and in the browser at 1100px and 390px in dark; those of panels in the window, in dark and in English.
Game Server's, and Drive's Storage and Recent Files, were laid beside v0.5's. The others were compared with its code. Not looked at: Bot Creator's while a bot is online.

## Game Server (Minecraft)

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Servers | Yes | A card names its computer when there are several. |
| New server | Mostly | No Configure button and no upload of a `.mrpack`. |
| Overview | Yes | "Port Conflict Detected" never comes up, as a server whose port is taken starts on a free one. |
| Players | Mostly | At most 200 rows, with a line that says how many more. |
| Worlds | Mostly | Deleted worlds are listed with Put Back. A copy shows how far it is and can be stopped. |
| Game Rules | Yes | |
| Datapacks | Yes | |
| Resource Pack | Mostly | The empty card on top is left out on a phone. |
| Versions | Yes | |
| Plugins, Mods | Yes | |
| Modpacks | Yes | Updating one says that mods someone added stay, as they do here. |
| Options | Yes | The notice also names Whitelist, which applies at once here. |
| Files | Mostly | Upload, New Folder, Rename and Delete are only in the menu of a right click. Files can't be dragged. The window colors fewer kinds of text. |
| Logs | Yes | |
| Backups | Mostly | The folder of the backups isn't shown. |
| Automation | Mostly | The time zone can be called "US/Pacific" instead of "America/Los_Angeles". |
| Advanced | Yes | |
| Loader | Yes | Also when the server has no such files yet. |
| Crossplay | Yes | |
| Chat | Yes | It goes back 300 lines, not 1000. |
| Map | Yes | Names are written as players write them, not in lower case. The coordinates stay right while the map is dragged. When a face can't be had, Players says why instead of a notice here. In the window, what's behind the coordinates isn't blurred. |

- **Browser:** every page at 1200px in light and dark, and at 390px in light. Dialogs mostly at 1200px in light.
- **Window:** every page in both themes. At phone width: Home, Servers and Files, in dark.
- **Not looked at:** the dialog for uploading a world, a phone in dark, and what pages show while they load.

### Factorio

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Setup | Yes | |
| Overview | Yes | The only world is named before the first start. A stop shows `/quit`. |
| Players, Chat | Yes | |
| Worlds | Mostly | Deleted worlds are listed with Put Back, but not those deleted with v0.5. |
| Versions, Options, Files, Logs, Automation, Advanced | Yes | |
| Backups | Yes | The server isn't stopped for one. |

- **Browser:** every page at 1200px in light, half of them in dark, and most with their dialogs at 390px in light. Players, Worlds, Options and Automation in Spanish and French.
- **Window:** Overview, Chat, Players, Worlds, Versions, Options and Automation in light, Versions and Players in dark.

### Terraria

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Setup | Yes | tModLoader's page doesn't name the Terraria version it's made from. |
| Overview, Chat, Options, Versions, Automation, Advanced | Yes | |
| Players | Yes | |
| Worlds | Mostly | Deleted worlds are listed with Put Back. |
| Mods | Yes | One mod that can't be updated doesn't hold up the others, and those that left the Workshop are named in a dialog. A damaged file has one reason instead of six. |
| Logs | Yes | Empty for tModLoader, as in v0.5. |
| Backups | Yes | The server isn't stopped for one. |

- **Browser:** every page and most dialogs at 1200px in light; Worlds, a player, the message and Mods at 390px in dark. Mods and Overview in Spanish and French.
- **Window:** Overview in dark, Mods with its dialogs in both themes.
- **Not looked at:** the dialog for uploading a world.

### Valheim

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Setup | Yes | |
| Overview | Yes | |
| Players | Yes | Two with the same name are told apart by their account. |
| Updates | Yes | |
| Options, Logs, Automation, Advanced | Yes | |
| Files | Yes | Files whose names start with a dot are listed instead of counted. |
| Backups | Yes | |

- **Browser:** every page at 1200px and 390px in dark, and Overview, Players, Options, Updates, Backups and setup at 1200px in light. The dialogs for a player, a ban and stopping at 1200px in light and 390px in dark. Overview, Players, Updates, Options and Backups in Spanish and French at both widths. A download and an update with the real Steam, which v0.5's stand-in can't show, so those were compared with its code.
- **Window:** Servers, Overview, Players with a player, Updates and Options in light; Updates, a player and Backups in dark. Not at phone width.

### Palworld

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Setup, Updates | Yes | |
| Overview | Yes | |
| Players, Chat | Yes | Two with the same name are told apart by their account. |
| Options, Logs, Automation, Advanced | Yes | |
| Files | Yes | |
| Backups | Yes | The server isn't stopped for one. |

- **Browser:** every page with the real server at 1200px in light, most at 390px in dark, and some in Spanish and French. A player's page and their dialogs only with a stand-in's players.
- **Window:** not looked at.

### Rust

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Setup, Updates | Yes | |
| Overview | Yes | |
| Players, Chat | Yes | Two with the same name are told apart by their account. |
| Map | Yes | Until the server stops, it's the map that's played on, not the one that Options has for the next start. |
| Options, Files, Logs, Automation | Yes | |
| Advanced | Mostly | An RCON password that begins with `-` isn't taken, as the game would read it as something else. |
| Backups | Yes | The server isn't stopped for one. |

- **Browser:** the pages with the real server at 1200px in light, and Map at 390px too. Map with the wipe and its notices, and Players with a ban.
- **Window:** not looked at. Nor were Spanish and French.

### Garry's Mod

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Overview | Yes | |
| Change map | Yes | A map whose picture can't be read says so, where v0.5 has it as one without. |
| Players | Yes | Two with the same name are told apart by their account. |
| Options, Updates, Chat, Logs, Backups, Automation | Yes | |
| Advanced | Mostly | v0.5 makes up an RCON password when there's none. Here there's none until someone sets one, as the panel doesn't need it. |

- **Browser:** Overview, Players, Options, Advanced, Updates and Change map at 1200px in light, a player, a ban and Change map at 390px in dark, and all but Updates in Spanish and French.
- **Window:** not looked at.

### Team Fortress 2

What isn't here is as with Garry's Mod.

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Setup | Yes | |
| Maps | Yes | |
| Add maps | Yes | A map of the Workshop that waits can still be clicked, which does nothing. PaperUI's card loses its text when it's disabled later. |
| Mods | Yes | When the plugins can't be read there's no Try again: they're read again by themselves every 3 seconds. |

- **Browser:** all of these at 1200px in light, and setup, Maps and Mods at 390px too.
- **Window:** Overview, Maps, Mods, Options and Updates, of a server that's off.

### Counter-Strike 2

What isn't here is as with Garry's Mod.

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Overview, Players | Yes | Teams are there at once. v0.5 misses the line that says who joined which. |
| Change map | Yes | Without the previews of maps from the Workshop, which can't be played. |
| Updates | Mostly | Shows the version, where v0.5 says "Shown after the first start" for good. |

- **Browser:** Overview, Players, Options, Advanced, Updates, Change map and setup at 1200px in light.
- **Window:** not looked at.

## Drive

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Side menu | Mostly | One My Drive for all computers, as Pxl decided. No backups of single panels. |
| Folders | Mostly | No star on a file's picture. An upload that failed stays in the list instead of a notice. |
| Recents, Starred | Mostly | No search in them. |
| Photos, Collections | Mostly | On a phone the space between two lists is 24px instead of 30px. |
| People & Pets | Yes | Compared with v0.5's code. |
| Search in photos | Yes | Compared with v0.5's code. |
| Trash | Yes | |
| Backed Up Folders | Mostly | Folders that are no longer backed up stay listed, with Remove All Backups. |
| Earlier Versions | Mostly | No download out of one. A right click removes a single backup. |
| Preview and details | Yes | |
| Link a folder | Mostly | No Show Folder. |

- **Browser:** every page at 1200px and 390px, in light and dark, and the dialogs but those below.
- **Window:** all of it in dark. In light: Photos, Recents, Trash, Backed Up Folders, Earlier Versions, a preview and the backup dialog. At phone width: the menu and Recents, in dark.
- **Not looked at:** People & Pets and the search by words on a phone, in dark and in the window, See All of people, Go to a Year, a folder's own menu on a phone, and in the window a text file's preview and dialogs at phone width.

## Settings

| Page | Same? | What differs, and why |
| --- | --- | --- |
| Computers | Mostly | This computer shows its name instead of "This Computer". |
| A computer | Yes | |
| Add a computer | Mostly | A new host key is shown and agreed to, where v0.5 takes it without a word. A computer with v0.5 can be added with its code, also when it's older. |
| Show Code | Yes | |
| Backups | Mostly | Folders aren't shown. Disks are listed by themselves, so Add doesn't offer them. |
| General | Yes | |
| Appearance, Endpoints, Help | Yes | |
| Report an Issue | Yes | What's sent has its own order: the computer, its panels, then the end of each log. |
| Updates | Mostly | Also in a browser. "Update everything now" looks for a new app too, which the window shows. |
| App update: button and dialog | Mostly | The folder button stays at the right of it, so it doesn't move when an update comes. When a look in the background fails, only the button says so. |
| Panel Library, and a panel's page | Yes | A panel that's installed but not in the library only has its Information. |
| A tile's menu, and its dialogs | Yes | |
| Permissions | Left out | Panels are programs now, and have none to ask for. |

- **Browser:** every page at 1200px and 390px, in light and dark, and the dialogs but those below.
- **Window:** in dark all pages, in light Computers, a computer and Add a Computer. At phone width: Computers, in dark.
- **General, Appearance, Endpoints, Help and their dialogs:** beside v0.5 at 1200px in light, and in the window in light and dark. Their menus are wider than v0.5's.
- **Panel Library, a tile's menu, its dialogs and Updates:** in the browser and in the window at 1100px in light, with one computer. Not beside v0.5, only compared with its code.
- **App update:** in the window in light, ready in English and French, available in Spanish, failed in French and Spanish. The button beside the published v0.5.0's.
- **A computer and Add a Computer over SSH:** each step beside v0.5 in the browser at 1200px in light, with a stand-in for what's set up.
- **Not looked at:** signing in with a password over SSH in the window. Everywhere, the error after a wrong code, Reconnect, removing a location, and signing in to a service.
- **Only the rewrite's seen, not v0.5's:** a computer that's away, removing one, and the choice when an address has several.

## Terminal

| Part | Same? | What differs, and why |
| --- | --- | --- |
| Tabs, along the top and down the side | Yes | |
| Splits | Yes | |
| Menus | Yes | |
| Find | Mostly | In a split it's as wide as its shell instead of the panel. |
| Questions before closing and pasting | Mostly | The window doesn't color the command. |
| No tabs, and a shell that ended | Yes | |
| Saved commands | Mostly | How a command went stands in its row, without a tooltip. With no tab open their button isn't in the bar. |
| Keys on a phone's screen | In browsers | The window on a touch screen has none. |

- **Browser:** all of it at 1200px in light, and nearly all in dark and at 390px in light. At 390px in dark only the start.
- **Window:** most of it at 1200px in dark. In light the start, a tab's menu, renaming and closing. At phone width: the start and a menu in dark, a split in light.
- **Not looked at:** Split Down, notices about a computer that's away, the menu for a tab on another computer, and in the window the question before pasting and the page without tabs.

No page was compared in Spanish or French. The words are the app's own.

## What the rewrite adds

v0.5 has none of these. They were taken out, and Pxl wanted them back on 2026-12-25:

- Files: buttons for uploading and new folders, and dragging files to another folder.
- Worlds: uploading a folder, a warning for a world from a newer version, and switching worlds while the server runs.
- Players: filters for all and for banned players, and banning while the server is off.
- Versions and plugins: installing the same version again, a warning before an older one, stopping an install, Show More in the
  library, and an update for a single plugin.
- Modpacks: choosing one while setting up a server.
- Drive: search in Recents and Starred, stars on files, and downloading out of an earlier version.
- Pumpkin, as server software for Minecraft.
- An upgrade in the Account menu says what the saved card is charged, and asks first.

And these were there already, and stay:

- Worlds: Recently Deleted with Put Back, and stopping a copy.
- Backups: stopping one while it runs. In Drive, removing a single one, and folders that are no longer backed up.
- Settings: a link to open a service's sign-in again, and signing in from a browser.

## Choices

Pxl can still change any of these:

- A deleted world's `.trash-…` folder isn't shown in Files. The one with a deleted player's data is, as its dialog says to look there.
- The computer someone is at is called "This Computer", as in v0.5, until someone gives it a name. In a browser it goes by its name.
- Updating a modpack keeps mods that someone added, and a modpack's mods aren't updated one by one.
- A server whose restore failed stays in the list with a Remove button.
- Closing the window asks about a text file that isn't saved.
- When a server's port is taken it uses the next one and says so. v0.5's dialog could stop a program that wasn't its own.
