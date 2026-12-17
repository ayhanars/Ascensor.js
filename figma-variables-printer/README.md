# Variables Printer — Figma plugin

Prints the variables, text styles, effect styles and colour styles of a Figma file onto the
canvas as a brand-aware token sheet, with WCAG 2.2 and APCA contrast scores.

Built for a two-brand setup (**Commerzbank** and **comdirect**): every mode or collection whose
name contains a brand matcher gets a brand badge and a tinted column header, so the two brands
sit side by side and are never confused.

## What it prints

| Section | Content |
| --- | --- |
| Colours | One column per mode. Swatch (bound to the variable and pinned to the mode, so it stays live), hex + alpha, alias chain (`↳ colour/yellow/500`), WCAG ratio badge (AAA / AA / AA large / Fail) and APCA Lc against white, black and optionally a chosen colour variable (e.g. `bg/page`, resolved per brand). |
| Numbers | Split into Spacing, Radius, Sizes, Stroke widths, Typography numbers, Opacity, Elevation. Spacing and sizes render as bars, radii as rounded squares, strokes as lines, opacity as a tinted square. |
| Strings / Booleans | Values per mode, with alias chains. |
| Contrast matrix | Per mode: foreground-ish colours (text, icon, on-*) × background-ish colours (bg, surface, …). Each cell shows the real pairing with its ratio and a level stripe. Patterns are editable. |
| Text styles | Sample set in the style, family/weight/size/line-height/tracking/case, bound variables, and the WCAG minimum the style needs (3:1 for large text, otherwise 4.5:1 AA). |
| Effect styles | Live preview card with the style applied plus each shadow/blur spelled out (offset, blur, spread, colour, opacity) and bound variables. |
| Colour styles | Swatch, value (solid, gradient stops, image), bound variable, contrast badges. |

Composed colours (colour + opacity alias), cross-collection aliases (matched by mode name,
otherwise default mode) and enabled library collections are all resolved. Motion (easing/timing)
variables are counted but not drawn.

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
2. Choose the sections and the contrast targets. "Contrast on variable" lets you pick e.g. your
   page background so each brand column is measured against *its own* background.
3. **Print to canvas**. The sheet is placed to the right of existing content; with
   *Replace the previous printout* on, re-running swaps the old sheet in place.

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
- `src/figma/render.ts` — builds the frames/tables/cards.
- `src/figma/resolve.ts` — alias and composed-colour resolution with a cache.
- `src/figma/nodes.ts` — small auto-layout helpers (frame, text, pill, swatch).
- `src/lib/color.ts` — hex, compositing, WCAG 2.x contrast, APCA (0.0.98G-4g constants).
- `src/lib/classify.ts` — brand detection, number categories, fg/bg heuristics.
- `src/ui.html` — the plugin panel.
