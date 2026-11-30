# Component Status — Figma plugin

Scans the components of the current Figma library file, takes one JSON file per
brand (**COBA** and **Purple**) with the versions implemented on iOS and
Android, and generates a component status table on the canvas.

Plain TypeScript, no UI framework, no runtime dependencies. The only network
access is to the Figma API, and only when you link other library files.

## Install

1. Build the plugin:

   ```sh
   cd component-status
   npm install
   npm run build
   ```

   This bundles `src/code.ts` into `dist/code.js`. The UI is `src/ui.html` and is
   loaded directly by the manifest.

2. In the Figma desktop app open any file, then go to
   **Plugins → Development → Import plugin from manifest…** and pick
   `component-status/manifest.json`.

3. Run **Plugins → Development → Component Status** inside your library file.

While developing, `npm run watch` rebuilds `dist/code.js` on every change. Use
**Plugins → Development → Hot reload plugin** (or re-run the plugin) to pick the
change up.

## How it works

The plugin window has three steps on one scrolling screen. Later steps unlock
as earlier ones complete.

### 1 · Components (automatic)

On open the plugin loads every page and collects the library components, with a
live counter and the page currently being scanned. These pages are skipped
(emojis, markers such as `▸` or `🟣`, and extra spaces are ignored, so
`🟣 WIP Purple` and `WIP Purple` both match): **WIP**, **WIP Purple**,
**File template assets**, **Annotations**, **Text Resizing & Landscape** and
**Local components**. The list lives in `SKIPPED_PAGES` in `src/code.ts`.
Components inside a section or frame named **Organisational** are skipped
too, in this file and in linked files (`SKIPPED_SECTIONS`).

- a **component set** counts once, by its set name (variants are ignored);
- a plain **component** counts only if it is not inside a component set;
- components whose name starts with `.` or `_` are skipped.

Component names are cleaned for the table: emojis are removed and a version
token in the name (`🔵 Button v2.3.0`, `Card (1.2.0)`, `Modal - v2.0.0`) is
moved into the Version column, leaving `Button`, `Card`, `Modal`. The cleaned
name is what JSON names are matched against. The original Figma name is shown
as a tooltip in the list. Accepted version styles: `v2.3.0`, `2.3.0`, `v.2.3.0`.

Components whose name contains "purple" get a light purple row background in
the table and in the Step 1 list.

If the name has no version, the plugin reads the **description** field:

| Line in the description | Result |
| --- | --- |
| `Version: v2.3.0` (also `Version: 2.3.0` or `Version: v.2.3.0`) | version, normalised to `vX.Y.Z` |
| `Type: Atom` or `Type: Component` | type |

If there is no `Type:` line, the component is an **Atom** when its page name or
any parent frame name contains "atom", otherwise a **Component**. Components
with no version get a "no version" tag. Duplicate names are kept and listed as
a warning. **Hide components without a version** (on by default) removes
them from the list and from the generated table; untick it to include them.
Every row has a checkbox on the left: untick a component to leave it out of
the generated table (it stays available for mapping). The count of excluded
components and an **Include all** link sit under the list, and the choice is
saved on the Figma file.

#### Other library files

A plugin can only read the file it runs in, so other files (an atoms library,
for example) are scanned through the Figma REST API:

1. Click **Set token** and paste a personal access token
   (Figma → Settings → Security → Personal access tokens, scope
   *File content: read*). It is stored with `figma.clientStorage`, on your
   computer only, never in the file.
2. Paste a file link (or file key) and click **Add**. The plugin fetches the
   file's published component sets and components, applies the same page
   skipping, name cleaning and version rules, and merges them into the list.

Remote components show their file name next to the type, in the list and in
the table, and their **Go to Component →** button opens the component in its
own file. Linked files are remembered on the current document so they reload
on the next run. The API lists **published** components only; unpublished
ones in the other file are not visible to it.

#### Change log sub-rows

The table can show the history of every component as sub-rows (version,
date, change type, description), newest first. Two sources are combined:

- **The change log table on the canvas.** Click **Find in file** to search
  every page, or select the section or frame holding the table and click
  **Use selection**. A row is any layer named "Change log Row" or any layer
  holding a "Version Table Cell" and a "Description Table Cell" (the master
  component is ignored). Each row is read through its cells (Component,
  Version, Status, Description) and the nearest "Published on dd.mm.yyyy"
  text above it gives the date, whether the date is in the same text layer or
  a separate one. The choice is remembered on the document and re-read on the
  next run; **Clear** forgets it.
- **Version lines in component descriptions**, for older history:

  ```
  v1.2.0 - Added outlined variant
  1.1.0 (12.03.2024) Fixed padding
  ```

  A line starting with a version starts an entry; following lines without a
  version continue it. `Version:` and `Type:` lines are ignored.

When both sources have the same version the change log entry wins. Step 3 has
a checkbox to include the sub-rows and a "last N versions" limit (0 = all).

### 2 · Upload

Drop (or click to browse) one `.json` file per brand. Both platforms live in
the same file:

```json
{
  "brand": "coba",
  "updatedAt": "2026-10-03",
  "platforms": {
    "ios":     { "Button": "v2.3.0", "Select": "v1.5.1", "Date Picker": null },
    "android": { "Button": "v2.3.0", "Select": "v1.4.0" }
  }
}
```

- `brand` must be `"coba"` or `"purple"` and must match the drop zone.
- `platforms` holds `ios`, `android` and/or `generic` objects (at least one).
  `generic` is for shared multiplatform code and applies to both platforms
  unless an `ios` or `android` entry overrides the same name. Values are
  version strings or `null`; `null` or a missing key means **Not Started**,
  and `"n/a"` means **Not applicable** (shown with a dash).
- The annotated exports from the code base are accepted as they are, comments
  and trailing commas included, in both styles:

  ```
  "CocoBadge": "1.1.1",  # Figma-ID: 66:1117, File: coco-ui/src/commonMain/kotlin/atoms/CocoBadge.kt
  "Badge": "v1.2.2", // Figma: 66:1117; APIs: CocoBadge; File Figma refs differ from metadata: 45:1018
  "Card Two Line [Figma 5318:33842]": "v1.0.0", // Figma: 5318:33842; APIs: CocoCardTwoLineBadge
  ```

  Entries may also be objects, as in the export from the code base:

  ```json
  "Badge": { "version": "v1.0.0", "componentId": "66:1117", "api": "CocoBadge" }
  ```

  All three shapes can be mixed, even inside one file. A full-line `//` or
  `#` comment directly above an entry belongs to that entry, so its
  `Figma:`, `Figma file:` (the file key the id belongs to) and
  `recorded label:` values are used; other full-line comments are ignored.
  A `[…]` suffix in a key (`Bank Cards [CocoCreditCard]`) keeps the key
  unique but is dropped for name matching. When an id is not found and its
  `Figma file` is known, the "not found" list names the file keys that are
  not linked yet. A Figma node id (`66:1117` or
  `66-1117`) can come from a `Figma:` / `Figma-ID:` label or from a
  `[Figma …]` suffix in the key or a `componentId` field; other ids for the
  same name (the other platform's `componentId`, or "File Figma refs differ
  from metadata: 45:1018" in a comment) are tried as fallbacks. Ids are
  resolved against this file first, including ids that point at a variant or
  a layer inside a component, then against linked files. A resolved id maps
  the JSON name automatically and the row says "via Figma-ID". Ids are
  checked **first, for every entry**: when an id points at a different
  component than the name does, the id wins and the row says so, and the
  component that merely shares the name does not read that entry. Only
  entries without a resolvable id fall back to name matching, the
  similar-name suggestion and the manual dropdown. A "Figma-IDs" line under
  the drop zones counts how many ids the files contain, how many resolved
  and how many were not found, with the list of the missing ones (node ids
  are per file, so a missing id usually comes from another library file:
  link it in step 1). **Re-apply Figma-IDs** discards manual choices in
  favour of the ids. A key with a `[Figma …]` suffix keeps the suffix
  as its identity (two entries can share a design name) but is compared to
  library names without it. `APIs:` and `File:` values appear in the mapping
  CSV.
- `updatedAt` is optional: the date the file's data was last updated, as
  `2026-10-03`, `03.10.2026` or a full ISO timestamp. It is shown in a caption
  above the table ("COBA · updated 03.10.2026 · coba.json") together with the
  file name and the generation date, so it is always clear which file was
  used. Without it the plugin falls back to the file's modified date and says
  so in the drop zone.
- Names are matched against library components case-insensitively, after
  trimming. A JSON name that matches several library components applies to all
  of them.

Once both files are valid the step shows how many library components were
matched and a list of JSON names that do not exist in the library. Each of
those gets a **manual mapping** dropdown: pick the library component the JSON
name belongs to, or leave it on *Ignore*. A name that is 1:1 with a library
name apart from spacing, punctuation or case is selected automatically. For
the others, the closest library name is shown in amber with its similarity
(character-bigram similarity, 70% or more) and a **Use** link; nothing is
picked until you click it. Every decision, including an explicit *Ignore*, is
saved on the Figma file the moment you make it and restored the next time the
plugin runs with the same JSON names. Change log names do not appear in this
list; it is only about the JSON files.

**Download mapping CSV** exports every JSON name with the library component it
resolves to, for the dev team to align names later. Columns: JSON name,
Library component, Match (`exact`, `figma-id`, `manual` or `ignored`), Figma
ID, Figma ID result (`resolved` / `not found`), Code APIs, Code file, Type,
Library version, Location (file / page) and Used in (brand · platform).

**Import mapping CSV** reads such a file back (or any CSV with a "JSON name"
and a "Library component" column, comma or semicolon separated) and applies it
to the dropdowns: a library name maps the JSON name to that component, an
empty one or `ignored` sets Ignore. Names already matching by themselves are
left alone. The result line says what was applied and lists library names it
could not find. Use it as a backup if the mappings saved on the file are lost.

Sample files live in [`samples/`](samples).

### 3 · Generate

**Generate table** builds the table on the current page with Auto Layout only.
Status per component × brand × platform:

| Condition | Status |
| --- | --- |
| implemented is `null` or missing | ○ Not Started |
| implemented is `"n/a"` | – Not applicable |
| implemented equals the library version (or the library has no version) | ● Implemented |
| anything else | ◐ Update available, with `on vX.Y.Z` underneath |

Each row stores the component id as plugin data, and the **Go to Component →**
button is a node hyperlink: clicking it in Figma jumps to the component.

Regenerating finds the previous table on the page (by plugin data) and replaces
it in place, keeping its position. Rows are built in batches so large libraries
do not freeze Figma.

Fonts: IBM Plex Sans / IBM Plex Mono, falling back to Inter / Roboto Mono if
they cannot be loaded.

## Project layout

```
component-status/
├── manifest.json      Figma plugin manifest (dynamic-page access, api.figma.com only)
├── package.json       build scripts (esbuild + tsc typecheck)
├── tsconfig.json
├── src/
│   ├── code.ts        main thread: scanning, status logic, table builder
│   └── ui.html        plugin UI with inline CSS/JS
├── samples/
│   ├── coba.json
│   ├── purple.json
│   ├── purple-with-ids.json   annotated export with # Figma-ID comments
│   └── coba-objects.json      export with { version, componentId, api } entries
└── dist/code.js       build output (generated, not committed)
```

## Messages between UI and main thread

| Direction | Message |
| --- | --- |
| main → UI | `init {token, remoteFiles}`, `scan-progress {count, scanned, total, pageName}`, `scan-done {components, skippedPages, mappings, excluded}`, `remote-done {key, fileName, components, skippedPages}`, `changelog {entries, rows, frames}`, `token-saved {hasToken}`, `ids-resolved {map}`, `generate-progress {done, total}`, `generate-done {count}`, `error {message}` |
| UI → main | `generate {components, coba, purple, mappings, history, dates}`, `rescan`, `changelog-from-selection`, `changelog-find-in-file`, `changelog-clear`, `remote-parse {key, fileName, componentSets, components}`, `save-token {token}`, `save-files {files}`, `save-mappings {mappings}`, `save-excluded {ids}`, `resolve-ids {ids}`, `close` |
