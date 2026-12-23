# Variables Printer — Figma plugin

Prints the variables, text styles, effect styles and colour styles of a Figma file onto the
canvas as a brand-aware token sheet, with WCAG 2.2 and APCA contrast scores.

Built for a two-brand setup (**Commerzbank** and **comdirect**): every mode or collection whose
name contains a brand matcher gets a brand badge and a tinted column header, so the two brands
sit side by side and are never confused.

## What it prints

Each run places a row of frames next to each other, to the right of your existing content:

**Overview · one frame per collection · Text styles · Effect styles · Colour styles**

| Frame | Content |
| --- | --- |
| Overview | Title, brands, list of frames, and how to read the accessibility results. |
| Collection | One column per mode, grouped by brand. Colours are grouped into Text, Icon, Background, Border and Other tables. Each swatch is bound to its variable and pinned to the mode, so it stays live. Numbers are split into Spacing, Radius, Sizes, Stroke widths, Typography, Opacity, Elevation, with bars and shapes. Strings and booleans are listed per mode. An optional contrast matrix per mode shows text and icon colours against backgrounds. |
| Text styles | One sample column per mode, with resolved font, size and spacing, and the contrast the style needs in that mode. |
| Effect styles | Live preview card per shadow or blur, with offset, blur, spread, colour and bound variables. |
| Colour styles | Swatch, value and bound variable, with the same contrast pairing as variables. |

## Brands

Modes named after a brand get its badge (comdirect: "Comdirect Light", "Comdirect"). Modes
without a brand word, such as Light, Dark, Value or Default 100%, count as **Commerzbank** in any
collection with two or more modes. You can change this under *Modes without a brand name*.
Tables and text styles show a brand band above the mode columns, so Commerzbank and comdirect
columns are grouped.


Every mode has a brand menu in the panel: Auto, one of the brands, **Both brands** or
**No brand**. Modes that were given the fallback brand only because no brand is in their name are
marked with **?**, so you can switch shared modes, for example global tokens used by both brands,
to Both brands. The choice is saved with the other settings.

## Accessibility from your library files (Scan → JSON → Load)

The plugin scores the colour combinations your components really use. Your components live in
other files than your variables, so the plugin moves the combinations between them as a JSON
file. No API key or network access is needed.

**In each design library file, in the "Scan library" tab:**
1. Tick the pages to scan. Pages named like covers, dividers, archives, changelogs or
   playgrounds start unticked, and the plugin remembers your choice for each file. Only ticked
   pages are loaded.
2. **Look in.** *Main components only* (default, fastest) reads each component and variant once
   and skips the copies placed on documentation pages; nested instances inside a component,
   such as the icon in a button, are still read. *Components and placed instances* also reads
   the copies. *All layers* also reads layers outside components. Hidden layers inside
   instances are always skipped, which makes Figma's search much faster.
3. Click **Scan**.
4. **Background for transparent layers.** Some text and icons have nothing painted behind them
   inside their component, such as a link or a ghost button. They are checked on
   `color-background-page` unless you type another variable name. You can set it per component,
   or type `none` to leave a component unscored. Names match loosely: `color-background-page`
   finds `color/background/page` and `colour/bg/page`.
5. Click **Download JSON**. You get `<file name>.colour-combinations.json`.

Faster scans: tick only the pages with components, keep *Main components only*, and split a very
large file into several scans. Load all the JSON files together; their combinations are merged.

**In the variables file, in the "Print variables" tab:** under **Which text / background
combinations?**, click **Load JSON files…** and pick the files, then print. Loaded files are
kept with the plugin until you remove them. Each combination is scored in every mode of the
collection, for example Light, Dark, Comdirect Light and Comdirect Dark.

How a combination is found: for each visible text layer and each small vector (icon, ≤ 64 px), the
plugin reads the colour variable bound to its fill or stroke. It then finds what is painted
behind it: a shape underneath it in the same parent that covers it, or the fill of a parent
frame. Translucent layers are stacked until an opaque one is reached. Variables are matched by
key, which is the same in the library file and in the variables file, and by name as a fallback.

- Text needs 4.5:1, or 3:1 when every use is large text (24 px, or 18.66 px bold). Icons need 3:1.
- A background without a variable is shown as `#RRGGBB (no variable)`. It does not change between
  modes, so it often fails in Dark. A chosen background for transparent layers is shown with
  "(assumed)".
- Text and icon colours that no scanned layer uses are listed under **Not checked**.
- **Skip backgrounds without a variable** (on by default) leaves out plain hex fills, such as a
  colour added behind a component to make it visible on the page. A see-through hex layer over a
  real background is dropped, and the pair is checked on that real background.
- Every combination is listed under each colour, failures first, then the worst ratio first.
- Choose **Guess from token names** to go back to name-based pairing, described below.

The JSON (`format: "variables-printer/colour-combinations"`) holds one entry per combination:
`role` (text or icon), `fg` and `bg` (variable name, key, the colour as scanned and opacity; `bg`
lists layers from nearest to the first opaque one), `count`, the smallest text size, and the
components it was found in.

## Accessibility guessed from token names

Only text and icon colours are scored, and only in collections ticked *Check accessibility*. That
box is off by default for global and primitive collections. Border colours get their own group and
are not scored.

Each colour name is reduced to its qualifiers. The plugin drops role words (text, icon,
background, border), filler (color, colours), states (hover, pressed, active, disabled) and
*inverse*. A text or icon colour is then checked only on backgrounds that fit it:

| Text / icon colour | Checked on |
| --- | --- |
| `color-text-button-primary` | `color-background-button-primary`, and its pressed or hover fills. Not secondary, not other components. |
| `color-text-default`, `-subtle`, `-success` | Generic surfaces (surface, page, canvas, default…), plus a background with the same intent word (`background-success`). |
| `color-text-default-inverse` | Inverse generic surfaces only. Inverse always pairs with inverse. |
| `color-text-controls-active` | `color-background-controls-active`. A named state must match. |
| `text/on-brand` | `bg/brand`. |
| `color-text-tooltip` with no tooltip background | Not checked. It is listed under *Not checked* rather than scored against everything. |

Text needs **4.5:1** (WCAG 1.4.3, AA) and icons **3:1** (WCAG 1.4.11). Disabled tokens are shown
but exempt. Each cell lists the worst pairs first, with an "Aa" or icon chip previewing the real
combination. *Preview pairs* on a collection card shows the pairing before you print.

## Text styles per mode

Text styles are shown once per mode of the collection their variables come from. For example,
Default 100% · Large 110% · X Large 200% · Comdirect, each with the font, size and spacing that mode
resolves to. Every font family a style can resolve to in any mode is loaded first, so a style
whose font family is a variable (one font for Commerzbank, another for comdirect) renders in both.
Only a family that Figma cannot access on this computer is flagged.

## Progress and stopping

The bar shows the real share of work done. Every table row, matrix row and style counts toward
the total, which is computed before drawing starts. The panel also shows the current step, the
token being drawn, elapsed time, an estimate of time left, and the number of layers created. If
Figma is busy with one large step for more than 8 seconds, the panel says so. An activity log
lists every step with timings.

**Stop** ends the run at the next row. The partial frames are removed and the previous printout
stays untouched, because old frames are only replaced once the new ones are complete.

Library collections are listed when the plugin opens but only imported when you print them, so
opening the plugin is fast and adds nothing to the file.

## Install (development build)

```bash
cd figma-variables-printer
npm install
npm run build
```

In the Figma desktop app: **Plugins → Development → Import plugin from manifest…** and pick
`figma-variables-printer/manifest.json`. Run **Variables Printer** from the Plugins menu.

`npm run watch` rebuilds `dist/code.js` on change (re-run `npm run build` after editing
`src/ui.html`, which is copied, not bundled).

## Using it

1. Tick the collections and modes to print. Brand badges show which modes were detected as
   Commerzbank / comdirect; edit the matchers under **Brands** if your mode names differ.
2. Tick *Check accessibility* on the semantic collections. Each card shows how many text, icon,
   background and border colours were recognised. *Preview pairs* lists which backgrounds each
   text and icon colour will be checked on.
3. **Print to canvas**. With *Replace the previous printout* on, re-running swaps the old frames
   in place.

Settings are remembered per user via `figma.clientStorage`.

## Development

```bash
npm run typecheck   # tsc against @figma/plugin-typings
npm test            # unit tests + an end-to-end run against a strict fake Figma API
npm run check       # all of the above, then build
```

`test/fake-figma.ts` models the plugin sandbox rules that usually break plugins at runtime
(unloaded fonts, FILL sizing outside auto layout, invalid paints, async-only lookups under
`documentAccess: dynamic-page`). It is not Figma: run the plugin in Figma before relying on layout
details.

## Layout of the code

- `src/code.ts` — plugin main thread: loads collections (local + library), talks to the UI, places the sheet.
- `src/figma/render.ts` — builds the frames, tables and cards.
- `src/figma/resolve.ts` — alias and composed-colour resolution with a cache.
- `src/figma/nodes.ts` — small auto-layout helpers (frame, text, pill, swatch).
- `src/lib/color.ts` — hex, compositing, WCAG 2.x contrast, APCA (0.0.98G-4g constants).
- `src/lib/classify.ts` — brand detection, number categories.
- `src/lib/roles.ts` — text / icon / background recognition and background pairing.
- `src/figma/progress.ts` — work-unit progress, time-based yielding, stop, timeouts.
- `src/ui.html` — the plugin panel.
