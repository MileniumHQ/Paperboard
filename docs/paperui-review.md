# PaperUI review for the native rewrite

Paths start at `packages/paperui/src/` unless they start with `apps/` or `panels/`. Those in v0.5's app and panels are in this repository's history, at `28d9b840d`.
**Main** means fix the web library or its callers now. **Rewrite** means decide before adding that component to the JSON contract.
Line counts cover the named source files, including comments, without their styles or imported helpers.

## Big

### 1. Shift selection includes disabled files · Main

`components/PaperFileView/types.ts:24` promises a disabled entry cannot be chosen.
Select a row, skip over a disabled row and Shift-click another. The range logic is in `components/PaperFileView/index.tsx:221`.
The entire slice goes into selection. Shift-arrow skips disabled endpoints but calls the same range function at line 247.
Select All and marquee already filter them at lines 270 and 382. Delete forwards every resolved selection at lines 261–272.
A bulk action can therefore include something the person cannot select directly.

Filter the ordered slice by eligibility, keeping the anchor and lead separate. Recheck eligibility when dispatching actions
because a reload can disable an already selected entry. Test both gestures and a reload between selection and Delete.

### 2. Drive actions disappear from the tab order · Main

`components/PaperList/index.tsx:763` renders a div without a focus stop or keyboard handler when selection is off.
The click at line 775 also runs for a disabled static row. The disabled style at `components/PaperList/index.module.css:108` only dims it and changes the cursor.
Drive uses this path to add to an album, merge people and open a collection in
`panels/dev.paperboard.drive/src/AddToAlbum.tsx:40`, `panels/dev.paperboard.drive/src/PersonWindow.tsx:60` and
`panels/dev.paperboard.drive/src/CollectionsView.tsx:59`.

Give `PaperListAction` (line 805) the description and trailing content these rows need and switch the callers.
Use a real button for the primary action and keep any secondary controls beside it. Reserve static rows for display.
Guard disabled activation in the existing click path too.

### 3. Settings change type on the way back to the parent · Main

`contexts/settingList.ts:43` accepts numbers and strings. `components/PaperSelectMenu/index.tsx:95` reads that value,
line 186 looks up the option with strict equality, and lines 205–207 stringify the choice into a text input.
`templates/PaperSettingList/index.tsx:61` takes every non-checkbox value as text.
Choose numeric option `2` in a named, list-controlled menu and the record gets `"2"`. The trigger can show the raw ID
instead of the option label. A named multi-selection also uses checkboxes (`components/contexts/selection.tsx:147`),
so the list sees one boolean instead of the selected values.

Have PaperUI controls report one typed field edit through the settings context. Keep DOM form handling for plain fields.
Use the same event in JSON with field name and typed value. Send only the changed field across the wire.
Lines 73–79 currently spread the entire parent record, so two edits before a controlled parent replies can overwrite one another.
I found string and boolean settings in `apps/paperboard/src/renderer/src/components/settings/GeneralSettings.tsx:43`,
but did not find a live numeric failure there.

### 4. File views depend on synchronous access to the panel · Rewrite

`components/PaperFileView/types.ts:47`, lines 67, 80–96 and 118–140 require browser Files, a synchronous drag rule,
a live view ref, async directory and Blob providers and a MouseEvent. `templates/PaperFileBrowser/types.ts:46` and lines 60–82
add reads, versioned writes, subscriptions and a promise to confirm leaving. Together the two index.tsx files are
837 and 592 lines. Drive uses the first at `panels/dev.paperboard.drive/src/Browser.tsx:440` and Game Server uses
the second at `panels/dev.paperboard.gameserver/src/components/Files.tsx:20`.

The timing already matters. `components/PaperFileView/index.tsx:560` requests selection and immediately opens the menu.
Drive at line 456 and `apps/paperboard/src/renderer/src/components/files/FilesModal.tsx:361` both read the parent's
selection in that callback. Across a round trip the menu could act on the previous files.

Send the effective paths and clicked ID together. Share a menu slot for background, single and multiple selection.
Send keyed directory pages, thumbnail handles, transfer IDs and allowed drop effects. Keep hit testing, focus and
drag feedback in the window. Send expand, move, rename and save requests with IDs and include the document version on save.
Share the folder model and keep editing as a separate composition. A flat list alone loses tree expansion,
range selection, drag targets and the unsaved-edit prompt.

### 5. The focused control loses its name · Main

- `components/PaperCheckbox/index.tsx:83` focuses a div with checkbox role. The label and description are siblings at line 111.
  Supplied ARIA attributes and native disabled state go to the inner input at line 95. The focused div has no link to the text.
  This affects consequential choices such as `apps/paperboard/src/renderer/src/components/settings/DataDirSetting.tsx:126`.
  Use one native checkbox as the focus target, associate its description and draw the ring on the visible box.
- `components/PaperSelectMenu/index.tsx:262` spreads the caller's accessible name onto the wrapper. The button at line 291
  only uses the component's own label. `apps/paperboard/src/renderer/src/components/settings/GeneralSettings.tsx:43`
  supplies an aria-label for language, leaving the button with just its current choice. Forward naming and description
  props to the trigger and preserve the selected value in its announcement.

## Medium

### Keyboard focus disappears on touch hardware · Main

`styles/styles.css:60` suppresses outlines on non-hover devices. `components/PaperCheckbox/index.module.css:24`,
`components/PaperToggle/index.module.css:7` and `components/PaperButton/index.module.css:77` restrict the replacement ring to hover-capable devices.
A tablet with a keyboard can tab without showing where focus went. Apply focus-visible regardless of pointer type.
Keep only hover effects inside the hover query.

### File keyboard handling steals keys from the sort buttons · Main

`components/PaperFileView/index.tsx:618` places buttons inside the view. Its bubbling key handler at lines 264–278 and 696
takes Enter even with no selection. Pressing Enter on a sort header can open the lead file or do nothing.
Handle view shortcuts only when the view owns focus. Put aria-sort on column headers, give the cells at line 649 gridcell
roles and connect the focused grid or listbox at line 691 to its active row or option with stable IDs.
Currently selection changes without identifying the keyboard lead to assistive technology.

### Touch can open a file but cannot extend a selection · Main

`components/PaperFileView/index.tsx:338` selects and opens on an ordinary touch. Adding a second file requires a modifier,
and line 361 excludes touch from marquee selection. A phone user cannot build a batch with those gestures.
Add a visible Select action with tap-to-toggle, count and Done. Keep ordinary taps opening files outside selection mode.
I did not check every host for its own workaround.

### Panel state and local editing need an explicit handoff · Rewrite

`components/PaperInput/index.tsx:61` accepts a validator and an input ref. Lines 319–329 pass browser events to handlers.
`components/PaperToggle/index.tsx:89` uses a returned Promise to decide how long a press can cause haptics.
Neither a DOM event nor a handler's return value exists in the JSON handler model in `docs/design.md:53`.
An older full tree can also arrive while the person is still typing.

Give editable controls stable IDs. Send value and edit sequence with input or commit, echo the accepted sequence
and error in the tree, and distinguish an explicit reset. Keep composition, cursor and pending edits in the window.
Use named local constraints for immediate validation. Drive haptics from the local interaction.
The 652-line input also chooses between code boxes, multiline, color and symbol fields at lines 164, 398 and 634.
Make those exclusive modes. A plain text field would lose code paste, picker preview and multiline resizing.

### Lists have six opportunities to close one tab · Rewrite

`components/PaperList/index.tsx:594` turns on a close button for any close callback, even with `closeable={false}`.
Lines 648–684 pass a native event and cancellation methods through item and list hooks. Both close callbacks
still run after a veto. Only the closed callbacks are withheld. A panel author can remove a tab in the wrong phase.
I found no direct uses of `onBeforeItemClose`, `onItemClose` or `onItemClosed` in the app or panels.
Terminal uses item-level `onClosed` at `panels/dev.paperboard.terminal/src/TabBar.tsx:134`.

Send one close request with the item ID. The panel can ask for confirmation and omit the item when accepted.
Keep reorder and button navigation local. Removing those from the 830-line list would lose draggable tabs and
arrow navigation. Removing the extra hooks loses synchronous interception by multiple owners.

### Layout and overlays require a browser to interpret the tree · Rewrite

`contexts/layout.tsx:6` accepts CSS flex strings and arbitrary min/max lengths. Lines 84–98 let even `fullWidth={false}`
erase an explicit width. `utils/theme.ts:19` accepts raw calc and CSS variables. `components/PaperButton/index.tsx:189`
also accepts classes and inline styles. Native authors would have to guess which layouts survive.
Use one size per axis (content, fill or token), min/max bounds, numeric grow and shrink, and named surface and spacing tokens.
Keep web-only styling outside the shared schema.

`components/PaperPopover/index.tsx:28` takes an HTMLElement as anchor. `components/PaperContextMenu/index.tsx:45`
calls it target and tests for HTMLElement at line 227. Use one anchor field holding a node ID or local pointer event ID,
plus placement. Resolve geometry, dismissal and focus return in the window so scrolling cannot detach the popup.

### Wizard navigation depends on a synchronous veto · Rewrite

`templates/PaperWizard/index.tsx:48` and lines 52–70 give steps a mutable controller, free-form data and a handler
returning a boolean. A remote validation result cannot stop a synchronous Next. Send current step ID, available actions,
pending state and validation errors. Emit a navigation request and advance when the panel changes the step ID.
A smaller window implementation drops imperative step registration and direct access to sibling data. Keep those in the panel.

### Sliders round valid values away and commit cancelled drags · Main

`components/PaperRange/index.tsx:40` rounds using only the step's decimal places. Running the helper with value 1.5,
minimum 0.5, maximum 5 and step 1 returned 2. Preserve the precision of both origin and step, including exponent notation.
Lines 130–134 and 194–195 route pointer cancellation through the same commit as release. An interrupted gesture can save
a preview. Track the active pointer, clear it on cancel and restore the last committed value without firing onChange.

### Explicit themes inherit the system scrim · Main

`styles/colors.css:39` sets black at 45%. System dark changes it to 60% at line 158.
Neither forced light at line 162 nor forced dark at line 200 sets `--paper-scrim`.
On a light system forced dark gets 45%, and on a dark system forced light gets 60%.
The modal backdrop at `components/PaperModal/index.module.css:11` changes with the OS despite the explicit choice.
Set both overrides and compare resolved token values for each forced theme under both OS preferences.

### Search fields repeat the same work with different semantics · Main

`panels/dev.paperboard.blocks/src/Library.tsx:125` and `panels/dev.paperboard.gameserver/src/games/source/MapCards.tsx:168`
repeat icon, placeholder and event extraction. Both omit a separate accessible name and search type.
`apps/paperboard/src/renderer/src/components/settings/EndpointsSettings.tsx:71` supplies both.
Add a search preset to PaperInput with a required name, search keyboard hint, standard icon and text change event.
Leave filtering and submission with the caller.

## Small

- **Rewrite** · `components/PaperList/index.tsx:182` and `components/PaperSelector/index.tsx:38` let horizontal override explicit vertical. Use one orientation enum as in `components/PaperRange/index.tsx:22` and state the default per component.
- **Rewrite** · `components/PaperList/index.tsx:257` stacks borderless and standalone styles while embedded also changes scrolling at line 194. Give authors one frame choice and a separate scroll axis so contradictory frames cannot depend on CSS order.
- **Main** · `components/PaperSelectMenu/index.tsx:268` leaves the named input enabled when the trigger at line 295 is disabled. Mirror disabled on the input so a disabled control stays out of form submission.
- **Main** · `components/PaperSelectMenu/index.tsx:185` treats an empty string as missing although line 405 permits it. A selected empty option shows the placeholder. Reserve undefined for no selection.
- **Main** · `components/PaperSelectMenu/index.tsx:441` stringifies keyboard IDs while line 186 compares typed values. Numeric 1 and string "1" share a highlight. Use distinct internal IDs.
- **Main** · `components/PaperSelectMenu/index.module.css:27` fixes the trigger at medium. Compact only changes the popup at `components/PaperSelectMenu/index.tsx:333`. Add field size so small and large button rows align as promised in `components/PaperButton/index.module.css:84`.
- **Rewrite** · `components/PaperRange/index.tsx:29` takes two format functions. Send number format, unit and optional spoken text per mark so the window can update the label during a drag.
- **Rewrite** · `components/PaperStatTile/index.tsx:12` and `paperboard/PaperWidget/index.tsx:175` duplicate meter types and call the same explanatory text label and caption. Share the metric fields and retain separate layouts for icon tint and fitted widget text.
- **Main** · `paperboard/PaperWidget/index.tsx:197` writes tone style after spreading HTML props, losing caller style unlike `components/PaperStatTile/index.tsx:66`. Merge it consistently in the web component.
- **Rewrite** · `styles/styles.css:301` defines a 22px inline control size with no literal consumer found in this checkout. `components/PaperInlineChip/index.module.css:17` inherits type instead. Check dynamic lookups before exporting an unused size.
- **Rewrite** · `motion/motion.css:5` calls 300ms mid and 400ms medium. Authors can easily choose the wrong duration. Give each a distinct duration name and generate both renderers from that scale.
- **Rewrite** · `marketing/MarketingButton/index.module.css:92` hardcodes padding, gap and font size. Keep those values in marketing tokens so a second renderer need not infer a button scale from CSS.
- **Rewrite** · `marketing/iconPlay/index.ts:78` samples images on canvas and line 352 runs frame physics. Keep these 493 lines site-only. A static icon layout loses scattering and collisions but needs no panel API.

- **Main** · `components/PaperSectionHeader/index.module.css:1` neither wraps nor cuts its title, so on a phone the actions cover it. "Computadoras" beside two buttons does at 390px. Let the row wrap.
- **Main** · `components/PaperList/index.tsx:523` puts a small loader where a large icon goes, so that row's words start left of the others. Keep the icon's width.
- **Main** · `components/PaperList/index.tsx` marks an item with an empty `value` as chosen in a list that has none. Treat only an equal, non-empty value as chosen.
- **Rewrite** · `components/PaperBadge/index.module.css:12` gives a badge a margin of its own, so a row of badges is spaced by its gap and that, and one in a corner isn't in line with what's under it. Leave the space to whoever places it.
- **Rewrite** · `components/PaperCard/index.tsx:47` has no padding unless a caller asks, so 255 of its 295 uses in the app and panels set it. Make that the default, as the JSON contract does.
- **Main** · `components/PaperSelector/index.module.css:1` pads the list and `motion/PaperEffect/index.module.css:5` adds a margin to items that are already 100% wide, so choice cards end 5px past the fields above and below them. Take both off the width.
- **Main** · `components/PaperSelector/index.tsx` has no `label`, which every other field has. A caller puts text above it that a screen reader doesn't connect to the choice, and that looks different from the names around it.
- **Main** · `components/PaperList/index.module.css:502` makes a panel's menu as wide as a phone, but line 397 still holds it to one and a half side bars, so a third of the screen is empty. The same cuts a menu list with `fullWidth` short. Lift the limit for both.
- **Main** · `components/PaperStatTile/index.module.css:29` colors `.tone .icon`, while `index.tsx:59` puts both classes on one element, so a tile's icon never gets its tone. It has to be `.icon.tone`.
- **Rewrite** · `templates/PaperPanel/index.tsx` and `templates/PaperSplit/index.tsx` are one idea, a choice that covers the list where both don't fit, built twice with two widths (520 and 680). `paperui/src/draw/beside.rs` draws both with one page and one bar.
- **Main** · `templates/PaperSplit/index.tsx` puts its page at the screen's own corner (`position="fixed"`), so in a panel's page it covers the bar that names it, unless the app draws that bar. It should fill the page that it's in.
- **Main** · `templates/PaperSettingList/index.module.css:122` moves an input under its title on a phone, but not a slider, which squeezes the title to a word per line. Add `[role="slider"]` there and at lines 130 and 135.
- **Main** · `templates/PaperSettingList/index.tsx` shows a control's name and doesn't give it to the control, so a screen reader says "switch, on" without what for, unless every caller repeats the title. Tie them together in the row, as `apps/web` and `paperui/src/draw/settings.rs` do.
- **Rewrite** · `components/PaperInput/index.tsx` sets its text again after each event because parent and field both hold it. Let the field hold what's typed and say it once, at Enter or when it's left. `PaperInput.on_change` in the JSON contract does.
- **Main** · `components/PaperBreadcrumbs/index.tsx:30` can't take what's dragged, though going up a folder is what its crumbs are for. Give it `PaperFileView`'s drop target, as `apps/web` does around it.
- **Main** · `components/PaperFileView/index.tsx:515` puts a tooltip on every name, which covers names that can be read already. Show it only where one was cut short.
- **Rewrite** · `components/PaperContextMenu/index.tsx:332` prints a `keybind` that does nothing, so each panel writes its shortcuts twice and they can differ. Let whatever has the menu do them, as `paperui/src/files/view.rs` does.
- **Main** · `components/PaperMarkdown` shows a task list's `[x]` as text with the words under it, and starts a new line wherever the source has one, which suits a chat but not a document. Draw tick boxes, and join lines in a file. `paperui/src/files/preview/document.rs` does both.
- **Main** · `components/PaperPreview` shows a file with nothing in it as a bar of a few pixels with a cut button. Say what it is instead, as `apps/web` makes it do.
- **Main** · `components/PaperFileView` has no Home and End, though its arrows work. `packages/paperui-native/src/files/view.rs` has them.
- **Main** · `components/PaperList` without a border paints its inset background over that of the card or page it's in. Leave it clear there.
- **Main** · `components/PaperMediaCard` has no banner until one of its tiles has loaded, so the page jumps. Keep its height from the start.
- **Rewrite** · `components/PaperSectionHeader` pads its title by 12px and inset `PaperText` by 19px, so a title and the words under it never line up. Take both from one value.
- **Main** · `components/PaperChip` always says `aria-pressed`, so a chip that does something once is read as a switch that's off. Say it only for a chip that can stay chosen. Its icon is also as small as its text, which no other button's is.
- **Rewrite** · PaperUI has no row that scrolls across, so Drive's photos bring their own CSS for one. The rewrite added `across` to `PaperGrid` (see Additions).
- **Main** · `utils/ansi.ts:35` draws a program's colors as they come, picked for a black screen, so a console's yellow (`rgb(187, 187, 0)`), white and bright colors can't be read on the light theme, nor blue on the dark one. Only one of bold, italic and underline is drawn (lines 40-47). Keep the hue and move the lightness to where it reads.
- **Rewrite** · PaperUI has no field for words with looks, so Game Server built its own editor for a server's message (`panels/dev.paperboard.gameserver/src/components/Motd.tsx`). The rewrite added `PaperStyledInput`, which looks like that one (see Additions).
- **Main** · `components/PaperInput/index.module.css:57` clips a field without a label with rounded corners (`overflow: hidden`), so when it sits between two pixels, as in a dialog, an edge of its border is gone. `templates/PaperSettingList/index.module.css:21` loses its corners the same way. `PaperList` has that fixed for itself only. `overflow: clip` with a margin of the border's width, and rounding the first and last row, would do it.
- **Main** · `components/PaperModal/index.module.css:154` lets the buttons at the bottom wrap only on a phone, so three of them run off a small dialog on a desktop. Put `flex-wrap` on `.footer` at line 191.
- **Main** · `templates/PaperSettingList/index.module.css:96` lets a long value lie over the title beside it on a phone, such as a license's name. The title's column needs `minmax(min-content, 1fr)`.
- **Main** · `components/PaperLoader/index.module.css:222` makes a centered loader as tall as the whole page (`min-height: 100%`), also beside other things, so a title above it is squeezed under the search field on a phone. `height: 100%` lets it shrink.
- **Main** · `components/PaperPreview/PaperPreviewModal.module.css:154` keeps a file's name and its buttons in one row on a phone, which leaves a letter of the name. Let the buttons go under it.
- **Main** · `components/PaperConsole/index.module.css:163` writes warnings in plain yellow on a yellow tint, which can't be read on the light theme. So is a warning's badge in `components/PaperFileView/index.module.css:238`. Lines 172 and 175 write information in the plain blue of a fill. Yellow has no ink like the other roles (`styles/derived.css:66`, `utils/colors.ts:26`): add one, and use inks for all of these.
- **Rewrite** · `packages/paperapi/src/strings.ts` has one language for the whole page, set by a call that nothing misses when a host forgets it: PaperUI then stays English, without a word. Take it from the document's `lang`.
- **Main** · `components/PaperIcon/index.module.css:50` pulls an icon 3px outward on both sides in a `button`, but a `PaperButton` with an `href` is an `<a>`, so its icon has 6px more around it than the button beside it has. Say it in `PaperButton` instead.
- **Main** · `components/PaperPageHeader` is as tall as what's in it, so the page under it moves between a tab with a button and one without. Give its row the height of a button.
- **Main** · `components/PaperQuote/index.tsx:64` draws an empty `PaperText` when it has only a title, whose gap makes it 3px taller at the bottom. Leave that out when there's nothing to say.
- **Rewrite** · PaperUI's surfaces each start their text elsewhere: 12px in a `PaperPageHeader` or card, 18px in a `PaperSettingList`, 9px in a `PaperList`. One over another, nothing lines up. Take all of them from one inset.
- **Main** · Bot Creator's page of a Discord server has a Refresh button (`panels/dev.paperboard.botcreator/src/components/Servers.tsx`), but the page follows the server by itself. The rewrite kept the button.
- **Main** · The count of problems on a panel's tile has its own background so the panel's icon doesn't show through it (`apps/paperboard/src/renderer/src/components/launcher/PanelProblems.module.css`), but under the pointer the button's hover color replaces it, and the icon does show through. The rewrite does the same.
- **Main** · Home's tiles have no focus ring of their own (`components/launcher/Launcher.module.css`), so Tab draws the browser's black one there and PaperUI's blue one everywhere else.

## From comparing pages

Found while the rewrite's pages were laid beside v0.5's. The rewrite has the same problems on purpose, unless a line says otherwise.
All are **Main**.

PaperUI:

- On a phone, the title of an add-on's page (`AddonDetail`) runs into its Uninstall button, and a long address in the text runs off the edge.
- On a phone, when such a page is short, its Uninstall button touches the X that closes it.
- A field, card or list that starts at a fraction of a pixel can lose its top border, such as World Size in New World.
- A card with a picture (`components/PaperMediaCard`) has its title about 5px lower than one with an icon beside it.
- The symbol of a file (`components/PaperFileView/index.module.css:181`) has an outline that goes around the corner that is folded away.
- `components/PaperPreview` fits a picture by its size when it opens or by its size when it has loaded, so the same picture shows at 64% or 65%.
- A search in `components/PaperFileView` that finds nothing turns the "Where" column back into "Kind".
- The last name in the app's bar nearly touches the edge of a phone's screen.
- `templates/PaperWizard`'s dots touch a wide button beside them on a phone.
- `components/PaperPageHeader` without a title, as on a phone, still draws its card when there's nothing in it. Resource Pack shows an empty one.
- `templates/PaperFileBrowser` has no place for buttons over its tree, doesn't say which file or folder is selected, and its files can't be dragged.
  The rewrite's page (`apps/web/src/browser.tsx`) finds the tree's header and rows in the DOM for that, so a change of their markup breaks it.

Game Server:

- Files says "Pick a file on the left" on a phone, where the list is the whole page. Its header then holds only a note, and an open file has no margin.
- With no file chosen, the word "Server" stands alone where the open file's name goes.
- Why a file can't be opened is only in English.
- Logs shows an empty box when a log is empty or the filter finds nothing.
- Versions disables its button while the server runs and doesn't say why. On a phone that button is cut off under the page's end.
- After any change of version it says the old plugins "won't load here" and offers to remove all of them, also when they would.
- New server has no way back from Choose Version to Server Software.
- A click on an installed datapack's card asks to remove it. Nothing on the card says so.
- The boxes for optional dependencies go away for a moment each time one is ticked.
- The question before installing a dependency lists every Minecraft version it supports.
- "Accept Transfers" says it lets the server send players away. The game's setting is about players that arrive.
- Game rules have English names and descriptions in every language, and some descriptions from the wiki miss words.
- `src/lib/versionProfile.ts` hides `locator_bar` on versions that have it: its "since" is 1.21.80.
- New World starts with the name "world", which is taken, and shows an error before anyone typed.
- "Bonus Chest" (`src/lib/worlds.ts:37`) writes `bonus-chest` to server.properties, which the game doesn't read.
- The Nether and the End are only looked for in `<world>_nether` and `<world>_the_end`.
- "This moves the overworld, nether directories…" misses an "and", and Close is that dialog's blue button.
- In a player's page Delete works while the server is off and the buttons beside it don't. In the rewrite Ban and Pardon do.
- Crossplay's switch says "Bedrock players can join." also while it's off.
- Update plugins failed on the test stage with "Refusing unsafe trash directory". That may be the stage. I didn't try a real install.
- A `PaperMediaCard` that goes disabled and comes back has nothing in it anymore, such as the cards of Change Map after that failed, or of Add Maps
  after one joined.
- "A map was listed more than once and play once." should say "plays once", or "is in it once".

Drive:

- A click on the folder that's chosen in the side menu does nothing while a folder in it is open.
- Backed Up Folders has a grey area under its list.
- Files in Earlier Versions have no pictures of what's in them.
- On a phone the buttons of Earlier Versions are bunched up at the left.
- In a photo search, the offer to recognize photos pushes the photos down when it comes.
- "Create" is squeezed by the field beside it in Add to Album.
- PaperUI has no round picture with a name under it, so People & Pets brings its own CSS for one.
- People without a name are only told apart by their picture: read aloud, each is "Someone, 4 photos".
- The bar over the folders in Add Files is only as tall as its words, so it looks squeezed.

Settings:

- On a phone the strip of sections doesn't scroll to the one that's open, and nothing says that there are more.
- "Add this computer" isn't in title case like the other titles.
- Cancel is the only button of the code's dialog, and it's blue.
- Add Bucket can be pressed with an empty form.
- A computer's icon is smaller and another blue in Backup Locations than in Computers.

Terminal:

- A grey strip of 26px stays under the shell when the panel opens. `src/lib/keyboardInset.ts` measures the frame while it still moves and takes the rest
  for a phone's keyboard. The rewrite doesn't have this one.
- "No matches" is cut to "No matc…" in the find bar, with room beside it.
- A split's second tab is 2px shorter than the others.
- The line beside tabs down the side ends above the buttons.
- The copy button in the close question covers the end of a long command.
- On a phone the buttons in the tab bar leave room for about two tabs.
- Moving the tabs while an ended shell shows says "Couldn't send the screen size".

## Additions

The rewrite added these to `packages/paperui`. They change nothing that was there, and Pxl hasn't approved them.

- `components/PaperStyledInput`: a field for words with looks, with `readAnsi`, `writeAnsi` and `ansiStyle`. It looks like the
  editor for a server's message in Game Server. `formats` says which of bold, italic and so on a game knows.
- `templates/PaperGrid`: `across`, a row that is scrolled across, and in `templates/PaperPage/index.module.css` the variable
  `--page-edge` with the page's own padding, which that row runs over.
- `components/PaperPreview/PaperPreviewModal.tsx`: `children`, shown in place of the viewer, for text that's edited where it's shown.

## Limits

Source review, except for "From comparing pages". I ran the range calculation in isolation. I did not launch the app, measure visual contrast,
use a screen reader or test touch hardware. I sampled callers and did not audit every prop, generated token lookup,
media decoder, editor, animation or native renderer. The remote timing cases are design risks inferred from the
proposed full-tree protocol. I did not reproduce them over a live connection.
