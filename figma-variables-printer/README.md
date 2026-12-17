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
| Collection | One column per mode (brand). Colours are grouped into Text, Icon, Background and Other tables. Each swatch is bound to its variable and pinned to the mode, so it stays live. Numbers are split into Spacing, Radius, Sizes, Stroke widths, Typography, Opacity, Elevation, with bars and shapes. Strings and booleans are listed per mode. An optional contrast matrix per mode shows text and icon colours against backgrounds. |
| Text styles | Sample set in the style, full spec, bound variables, and the contrast the style needs (3:1 large text, 4.5:1 otherwise). |
| Effect styles | Live preview card per shadow or blur, with offset, blur, spread, colour and bound variables. |
| Colour styles | Swatch, value and bound variable, with the same contrast pairing as variables. |

## Accessibility: text and icons on their real backgrounds

Only semantic collections are checked. Each collection has a *Check accessibility* box. It is
off by default for collections that look global or primitive (names such as Global, Primitives,
Core, Palette, Tokens), because a raw palette colour has no fixed background.

Inside a checked collection, each colour is recognised from its name as **text**, **icon**,
**background** or other. Each text or icon colour is then checked against the backgrounds it is
meant for, in the same brand mode:

1. A colour that names its background is checked on that background: `text/on-brand` on
   `bg/brand`, `icon/on-primary` on `primary` or `bg/primary`, `text/inverse` on `bg/inverse`.
2. Every other text or icon colour, such as `text/default`, is checked on the remaining
   backgrounds (page, surface, subtle…), not on the backgrounds that belong to on-* tokens.
3. If no background matches, it is checked on all backgrounds and the row says so.

Text needs **4.5:1** (WCAG 1.4.3, AA). Icons need **3:1** (WCAG 1.4.11, non-text). Tokens named
*disabled* are shown but exempt. Each cell shows the worst pairs first, each with an "Aa" or icon
chip previewing the real combination. APCA Lc is shown alongside, for information. The collection
header sums up pairs checked, passed and failed per brand.

The words that mark text, icon and background colours can be changed in the panel under
*How colours are recognised*.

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
2. Tick *Check accessibility* on the semantic collections. Each card shows how many text, icon
   and background colours were recognised.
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
