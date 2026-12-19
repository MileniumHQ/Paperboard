# Builder

Drag PaperUI components onto pages to make a site, a dashboard or a panel's screen.

- **Sites** - Builder opens on its sites, from every paired computer, the most recently edited first. A site holds its pages and the look they share; its card shows its first page, drawn live and shrunk, and it can be renamed, copied and deleted from there.

- **Drop to lay out** - Drop above or below something to stack it, or beside it to put the two side by side. There are no layout settings to learn.
- **Plain settings** - Spacing, Align and Background in plain words; everything else is under More.
- **Undo** - Every change to a site's pages and styling undoes and redoes; typing in one field undoes as one change.
- **Live values** - A page shows values that flows in the Blocks panel set, in its text or to decide what shows.
- **Buttons run flows** - A button fires an event, and a flow in Blocks runs when it's pressed.
- **Styling** - Each site picks its accent color, corners, font and light or dark look, and under More its own background and card colors, Google Fonts for headings and body text, corner radius, shadows and spacing.
- **Your own pictures** - An Image shows a picture you choose from your computer or drop on it; a press opens it larger.
- **Sections and backgrounds** - A Section is a band of the page, edge to edge with its content kept to the page's width. The page, cards, sections and the navbar take a surface, or a background of their own: a color, a two-color gradient, or a picture. What sits on one is recolored so its text reads.
- **Navbar** - A site's top bar: a logo or icon, a title, links set in the settings, and any buttons dropped into it. On a phone its links go behind a menu button.

## How it works

A site is a document (`src/lib/contract.ts`): its styling and its pages. A page is a tree of nodes under the page itself, each a component with its props, and the values it declares. The editor edits the whole site and saves it whole, one save after another, so a change of a page, its name, the page order or the styling is one kind of change. Each save names the save it was made from, and the service refuses one made from a site saved since: two windows never write over each other. The window refused drops that change and the ones behind it, reads the site again and says so. The editor keeps each change to undo, as the site before and after it; a value renamed is renamed back when it's undone, and the history goes when the site changes under it (a failed save, or another window). Text props mix literal text with values. Any node can have a Show when condition, and a button names the event it fires.

The Blocks panel and a page talk two ways, each one way only. Blocks sets a page's values ("Set page value"), and the page only shows them. A button fires its event, and Blocks' `When <page> button <button> is pressed` trigger runs. A visitor can't run blocks; they can only press buttons the owner made.

Each site is one file, `site-<uuid>.json`: its name, its document and what Blocks set each page's values to. Page ids are unique across every site, since Blocks names a page by its id alone; a copy of a site gets new ones. A site whose file can't be read is listed with why, and can only be deleted.

A picture is copied into Builder's files on the site's computer as `images/<uuid>` when it's chosen, and the page reads it back from that computer's service in pieces. Pictures no page shows (as an Image, a navbar's logo or a background) are deleted when the service starts.

## Where things are

- `src/lib/contract.ts` - the page document, values and conditions, and the calls between the page and the service (`builderContract`). Everything else codes against it.
- `src/lib/document.ts` - pure document operations: make, insert at a drop target, move, remove, update, the path to a node, and the drop targets around one. The layout rules live here.
- `src/lib/components.ts` - the library: the PaperUI components a page can hold, their categories, defaults and settings. Data only.
- `src/App.tsx` - the home screen, or the open site's editor: the top bar, then the library, canvas and inspector.
- `src/sites/` - the home screen: every computer's sites, and making, renaming, copying and deleting one.
- `src/shell/` - the top bar with its menus, the site's pages and what can be done to them, the undo keys, and the layout around them.
- `src/library/` - the rail: the Pages list, the site's styling, the component library and the page's values.
- `src/canvas/` - the renderer (each component type to its PaperUI component), a page's styling as PaperUI tokens, where a drag lands and how that is shown, and selection.
- `src/lib/fonts.ts` and `src/canvas/fonts.ts` - the Google Fonts a page may use, and their loader. The panel CSP only allows its own fonts, so the loader fetches the CSS from the manifest's `fonts` endpoint, reads each face's file and adds it as a `FontFace`. The contract refuses a font that isn't on the list, and the loader refuses a face for one.
- `src/editor/` - the open site's editing state: its document, the open page, saves, undo and selection, and choosing and reading pictures.
- `src/inspector/` - a selected node's settings.
- `src/service.ts` and `src/service/` - the service: sites and their documents, values, events and pictures.
- `src/blocks.ts` - Builder's blocks: Set page value, Clear page value, Page value, List pages, and the When a page button is pressed trigger.
- `lang/` - every word the panel shows, in each language.
- `test/` - the document rules, the editor's saves and undo, and the service.
