# Builder

Drag PaperUI components onto pages to make a site, a dashboard or a panel's screen.

- **Drop to lay out** - Drop above or below something to stack it, or beside it to put the two side by side. There are no layout settings to learn.
- **Plain settings** - Spacing, Align and Background in plain words; everything else is under More.
- **Live values** - A page shows values that flows in the Blocks panel set, in its text or to decide what shows.
- **Buttons run flows** - A button fires an event, and a flow in Blocks runs when it's pressed.

## How it works

A page is a document (`src/lib/contract.ts`): a tree of nodes under the page itself, each a component with its props. Text props mix literal text with values. Any node can have a Show when condition, and a button names the event it fires.

The Blocks panel and a page talk two ways, each one way only. Blocks sets a page's values ("Set page value"), and the page only shows them. A button fires its event, and Blocks' `When <page> button <button> is pressed` trigger runs. A visitor can't run blocks; they can only press buttons the owner made.

## Where things are

- `src/lib/contract.ts` - the page document, values and conditions, and the calls between the page and the service (`builderContract`). Everything else codes against it.
- `src/lib/document.ts` - pure document operations: make, insert at a drop target, move, remove, update, the path to a node, and the drop targets around one. The layout rules live here.
- `src/lib/components.ts` - the library: the PaperUI components a page can hold, their categories, defaults and settings. Data only.
- `src/App.tsx` - the panel's layout: the top bar, then the library, canvas and inspector.
- `src/shell/` - the top bar with its menus, the pages and what can be done to them, and the layout around them.
- `src/library/` - the rail: the Pages list, the component library and the page's values.
- `src/canvas/` - the renderer (each component type to its PaperUI component), drop zones and selection.
- `src/inspector/` - a selected node's settings.
- `src/service.ts` and `src/service/` - the service: pages and their documents, values, and events.
- `src/blocks.ts` - Builder's blocks: Set page value, Clear page value, Page value, List pages, and the When a page button is pressed trigger.
- `lang/` - every word the panel shows, in each language.
- `test/` - the document rules.
