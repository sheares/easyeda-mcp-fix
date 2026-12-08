# EasyEDA Pro 4.1.126 and v1.8.0 (8 December 2026)

Branch `feat/eda-4.1.126`, on top of `a8fdb9f` (1.7.3, `feat/eda-3.2.209`). Version 1.8.0; not merged, tagged or
released. The steps still open are under "Picking this up" at the end.

## What changed in EasyEDA

- **Editor 4.1.126** (auto-update, about 4 Dec 2026; `version.txt` reads `4.1.126.e878aa07.837f8b, 12/04/2026`).
  `CFBundleShortVersionString` now reads 4.1.126 too.
- **Bundles:** runtime pro-api `0.3.99.0eaabe05` (was 0.3.59), host pro-ui `4.1.127.8ee312dc`, PCB editor pro-pcb
  `4.1.101.f324033e`, project manager pro-mgr `4.1.83.96deb591`. The old bundles are gone from disk, so "changed
  since 3.2.209" below rests on the 5 Nov note (`EDA-3.2.209-2026-11-05.md`).
- **The "since EDA v4.1.79" calls are now served** (static read of the host tables, confirmed live where marked):
  - `DMT_EditorControl.waitForDocumentReady` / `getDocumentReadyState`: served with a real polling wait (live: a
    wait on a document that never opened ran its full 6 s and answered `not-ready`, where 3.2.209 answered
    `unsupported`).
  - `PCB_Document.startAutoRouting` / `startAutoLayout` / `getAutoJobStatus` / `cancelAutoJob` / `getAutoJobLog`:
    served, so the auto-job probe now takes the `job` path. `getAutoJobLog` returns a snapshot
    `{logs, result, progress}`, not an array.
  - `DMT_Project.waitForReady` / `getReadyState`: no longer host RPCs; the runtime answers them itself over the
    project-manager bus and catches its own errors.
- **Removed:** only `PCB_PrimitivePour.rebuildCopperRegions` (we call it behind a `typeof` check). The per-pour
  rebuild now returns an array of regions; it does not rebuild plane layers.
- **`importChanges(uuid, force)`: `force` is now honoured.** The host runs a forced import with no dialog and applies
  every change. It refuses only on a board mismatch, duplicate components, or the documents being open in another
  window. `uuid` is still ignored.
- **Unchanged:** `getProjectFile` still defaults to `.epro2`; `{header}||{body}` document source; pick-and-place
  (xlsx default), flying-probe (zip holding one JSON) and BOM wrappers.
- **Schematic DRC (verbose)** now returns one record per violation, `{type, rule, primitives: [{primitiveId, sheet,
  name}]}`, with rule names such as `NETOBJECTONGRID`, `ATTRMATCHCODE`, `SHOWDANDLING`, `CHECKFLOATPIN`. 3.2.209
  returned categories with counts. A 169-part schematic gave 178 records, 68 KB as JSON.
- **Gerber and ODB++ export check cloud sync first** (host `qu.getGerberFile`, `qu.getOpenDatabaseDoublePlusFile`, and
  the app's own export dialog): `/PrjDB/project/checkHistorySynced`. When it fails the host returns
  `{__isError, __message: "Data synchronization in the cloud has not been completed, so Gerber cannot be exported.
  Please try again later."}`, and the runtime drops the message (it returns a `File` only when `arrayBufferData` is
  present). In this pass the check passed; it was not the cause of the failure below.
- **Renderer file reads are sandboxed.** The desktop host's `readFileSync` now runs every renderer read through an
  allow-list: the app's project, library, backup and internal folders under its base directory, the folders of open
  projects, and folders or files the user picked in EasyEDA's own dialogs. Anything else is refused
  (`outside-allowed-roots`), and the host logs `readFileSync denied: <path> (<reason>)`. The runtime's
  `readFileFromFileSystem` returns `undefined` on a refused read.

## Behaviour seen live on 4.1.126

Extension and daemon 1.7.3. Two existing projects, read-only: a schematic-only project (169 parts) created minutes
before by `project_import_file`, and a routed, poured 2-layer board whose state on 3.2.209 was saved on 5 Dec (DRC,
payloads, Gerber), so each answer could be compared with a known one. Nothing was written to either project.

| Tool | Result | Note |
|---|---|---|
| `server_info`, `list_instances` | ok | after a project switch in the window, `currentDocument` stays stale (cosmetic) |
| `project_import_file` (new project) | ok | |
| `project_get_structure` | ok | |
| `editor_open_document`, bare uuid | ok | returns `uuid@project` |
| `editor_open_document`, `uuid@project` | **returns null, no switch** (twice) | the per-request `document` switch strips the suffix and works |
| `sch_run_drc` | ok, per-violation records | see above; needs a cap |
| `project_export_file` (epro) | ok | NDJSON; the netlist read back equal to the source (0 of 507 pins differ; a planted moved pin was caught) |
| `sch_get_all_components`, `sch_export_bom` | ok | |
| `sch_get_connectivity` | ok | `components[].part` is the raw `={Manufacturer Part}` template, as on 3.2.209 (not new) |
| `pcb_run_drc` (strict, verbose) | `passed`, `[]` | same as 3.2.209 |
| `pcb_get_all_primitives` (component, via) | ok | 809 vias, set-equal to the 3.2.209 payload (id, net, x, y, hole, size) |
| `document_save_to_file` (PCB) | ok | 2,949 lines, 0 unknown, 0 invalid. Against the 3.2.209 save: no record gone, 18 new (layer-object toggles, one `D3_ATTRIBUTE`); other changes are fields 4.1 adds with defaults (`propagationDelay`, a round-hole `cornerRadius`, component `DeviceName` / `footprintPrimitives` / `pinSwapInfo`, panelize fields) and two layer names ("3D Shell Top Layer" is now "3D Top Layer"). Poured copper equal to 1e-12 |
| `pcb_export_to_file` gerber, bridge default layers | **"Failed to export file"** (three times) | cause below |
| same, explicit `{layerId, isMirror}` list | same failure | |
| same, `layers: []` (EasyEDA's default) | ok | drawing for drawing equal to the app's own Gerber export; adds `Gerber_DocumentLayer.GDL` |
| `pcb_check_orientation` | ok | same verdict and counts as 3.2.209; reads the `.epro2` export, flying-probe and pick-and-place |
| `pcb_check_track_widths` | pass | |

Against the 3.2.209 Gerber of the same board, the 4.1 export draws the same copper, mask, paste, outline and drills.
Two silk items per side differ only in form: 4.1 drops duplicate vertices from two region outlines, starts one
circular region at a different point, and moves one arc end by 0.01 µm.

### Why the bridge's Gerber export failed

The PCB editor's Gerber builder (pro-pcb, `CK`) looks each exported layer up in the request's `layerConfigs` and reads
its `fileName`:

    let V = j.layerConfigs.find(F => F.layerId == L); v = mVA(L, V.fileName, a)

The bridge sent `{layerId, isMirror}` entries (no `fileName`) and no entry for the drill-drawing layer 56, which 4.1
always exports. The host's own default list is every used layer except 56 as
`{fileName: Yne(id), layerName, layerId, isMirror: false}`, then 56 appended. The builder threw, the host answered
`{__isError, __message: "get gerber file error."}`, and the runtime returned `undefined`.

### Why mutual auth is off on 4.1

Every 4.1.126 connect logs "Extension could not read the ws-token file ..., continuing on Origin trust"; the last
3.2.209 connect logged "verified via hmac-v1". `~/.easyeda-mcp/ws-token` is outside the new read allow-list, so the
extension cannot read it, and the daemon falls back to its default policy (Origin trust). Nothing breaks, but the
hmac-v1 check is off until the token lives somewhere the host lets the extension read. With `EDA_WS_AUTH=require` the
daemon would refuse every 4.1 connection.

## v1.8.0

Built by a Sonnet worker from a written brief, then re-run here: `npm run typecheck` clean, `npm test` 333 of 333
(was 313), `npm run build`, `npm run smoke` PASS (112 tools). The `.eext` is
`build/dist/easyeda-agent-mcp-server_v1.8.0.eext`. Not yet run live.

| # | Change | Files | Tests |
|---|---|---|---|
| 1 | `editor_open_document` strips the `@project` suffix, as the per-request switch does (shared `switchToDocument`, library tabs kept), waits on the id EasyEDA returns and returns it | `src/extension/switch-document.ts` (new, eda calls injected), `switch-document-eda.ts`, `ws-client.ts`, `handlers/editor.ts`, `tools/editor-tools.ts` | `switch-document.test.ts` (4) |
| 2 | Gerber layer entries carry `fileName` and `layerName` (EasyEDA's own `Yne` / `h_` naming) and the drill-drawing layer 56 is appended once; caller lists get the same, their own fields kept; `layers: []` stays EasyEDA's default; a missing file now throws an error naming the 4.1 causes. ODB++ unchanged (untested on 4.1) | `handlers/fab-layers.ts`, `handlers/manufacture.ts`, `tools/manufacture-tools.ts` | `fab-layers.test.ts` extended |
| 3 | `sch_run_drc`: `maxErrors` (default 100) with `truncated {shown, total, omitted, hint}`, `summary.byRule`; the grouped note only for grouped records | `handlers/drc-result.ts`, `handlers/sch-document.ts`, `tools/sch-read-tools.ts` | `sch-drc-summary.test.ts` (5) |
| 4 | `pcb_import_changes` with `force: true` backs the PCB up first (a failed backup stops the call) and returns the SHA; the note is chosen by the instance's editor version (4.x, 3.x, or both when unknown). Without `force` there is no backup (the user applies changes in EasyEDA's dialog) | `tools/analysis-tools.ts` | `import-changes.test.ts` rewritten |
| 5 | `pcb_get_auto_job_log` reads an array or 4.1's `{logs, result, progress}`; returns logs, progress and trace / via counts, never the arrays; job-path status gives `traceCount` / `viaCount`; missing counts stay absent; cancel text says a job-path cancel discards uncommitted geometry. TODO for `engineConfig` (per-class widths) | `handlers/auto-job-shape.ts` (new), `handlers/auto-job.ts`, `handlers/autoroute-params.ts`, `tools/autoroute-tools.ts` | `auto-job-shape.test.ts` (6) |
| 6 | Pour rebuild texts read right on both builds; behaviour unchanged | `handlers/pour-fill.ts`, `tools/write-tools.ts`, `handlers/drc-result.ts` | text only |
| 7 | Version 1.8.0 | `package.json`, `package-lock.json`, `extension.json` | |

Guesses to confirm live: `layerName` for inner and custom layers (`Inner:2`, as in the `h_` table; only `fileName` is
known to be read), and whether appending layer 56 is harmless on 3.2.209 (no 3.2.209 left to test on).

### Live on 4.1.126 with 1.8.0 (same day, read-only, the routed 2-layer board)

The owner imported the `.eext` (extension 1.8.0 in `server_info`); `bridge_restart` loaded the 1.8.0 daemon
(`versionMismatch: false`).

| Check | Result |
|---|---|
| `editor_open_document` with `page@project` while the PCB was active | returns the tab id; `editor_get_current_document` is the schematic page |
| `pcb_export_to_file` gerber, no options (bridge list) | saved; 15 files, the same set as the 3.2.209 export (no Document layer); drawing for drawing equal to the app's own export |
| same with an explicit `{layerId, isMirror}` list (layers 1 to 8 and 11) | saved; equal to the default export, same file list |
| `pcb_export_to_file` odbplus, unchanged code path | saved (a `.tgz`); 14 layers incl. copper, mask, paste, silk, outline, both drills. ODB++ does not need the layer fix |
| `sch_run_drc` with `maxErrors: 5` | 5 listed, `truncated` 151 omitted, `byRule`: NETOBJECTONGRID 144, ATTRMATCHCODE 5, SHOWDANDLING 3, OBJECTOUTSIDESHEET 3, CHECKFLOATPIN 1. The same schematic gave 9 grouped warnings on 3.2.209: 4.1 adds rules |
| `pcb_get_auto_job_log` on a job id that does not exist | `{ logs: [] }` at once (no hang) |

Not run live (they change the board): `pcb_import_changes` with `force`, the auto-job start and cancel, pour rebuild.

### Token mirror for hmac-v1 on 4.1 (same day, the owner's pick)

The daemon now also writes the per-run token to `<app data>/<app>/cache.model.2/.easyeda-mcp/ws-token`
(`protocol.ts`: `edaAppDataBase`, `wsTokenMirrorPath`, `edaAppNameFromUserAgent`; `index.ts`: `writeTokenMirror`).
The 3D-model cache folder is on the host's read allow-list and not on its deny list (`.ssh`, `.aws`, `.config/gh`
and the like). The app data folder is `~/.config/<app>` on macOS and Linux and `~/AppData/Local/<app>` on Windows
(app.js `Tte`); `<app>` is `EasyEDA-Pro`, or `LCEDA-Pro` for the China edition, picked from the connecting
User-Agent. The copy is written 0600 in a 0700 folder, synchronously before every challenge (EasyEDA may clear its
cache; the challenge must still precede registration), only when the app folder exists, and removed at shutdown.
The challenge names the copy, else the state-dir token as before. The path keeps the shape the extension's validator
requires (parent `.easyeda-mcp`, basename `ws-token`), so the 1.8.0 extension needed no change and no reinstall. A
daemon on a custom `EDA_BRIDGE_STATE_DIR` writes no copy unless `EDA_APP_DATA_BASE` is set, so test daemons cannot
overwrite the user's token.

Tests (3 new, 336 in all): the path rules; a `require`-mode daemon with an `EasyEDA-Pro` and an `LCEDA-Pro` folder
names the right copy per User-Agent, the copy equals the state-dir token with modes 0600 / 0700, and hmac-v1
verifies in both directions through it; without the app folder the challenge names the state-dir token and no copy
exists. Planted faults, both caught: a wrong token written to the copy, and no copy written.

Live after `bridge_restart`: "Extension verified via hmac-v1" and "daemon verified via hmac-v1 mutual auth" on
EasyEDA 4.1.126, where every 4.1 connect before had fallen back to Origin trust.

### pcb-lint SCH-01 (fixed, same day)

`skills/pcb-lint/scripts/checks/sch_01_erc.py` now splits records by `type` (error / warn / info; no type, as on older
builds, is an error; an unknown type is an error), labels 4.1 records by rule and object names, and takes totals
from `summary.byType` so a capped list still counts every finding. 4 new tests (8 in the file); a planted fault
(every record an error) fails 3 of them; the skill suite passes (193). A replay of a real board's saved lint
payloads changes only SCH-01, from "1 error(s)" (3.2.209's grouped warning category read as an error) to
"9 warning(s)" as info.

Previously noted here: pcb-lint's SCH-01 (`skills/pcb-lint/scripts/checks/sch_01_erc.py`) counts every entry in
`errors` as an error. On 4.1 the entries are per-violation records with a `type` (here all `warn`), and the list is
capped by `maxErrors`, so it would report "100 error(s)" for 156 warnings. It should split by `type` and count from
`summary.byType`.

## Open

- ODB++ export not tested live on 4.1.
- PCB DRC: when EasyEDA could not assemble some results (`failedItems > 0`) and no group has violations, verbose DRC
  returns `[]` and the bridge reports `passed: true` (static read; not seen live, and not known whether it is new).
- Ready-waits are now active: each document switch or library open can wait up to 6 s for a slow document.

## Picking this up

State (8 Dec 2026): 1.8.0 installed and running live on 4.1.126; the read-only re-test passed (table above) and
hmac-v1 verifies again. Committed and pushed on the owner's word (branch `feat/eda-4.1.126`); not merged, tagged or
released.

Next, each only on the owner's word:

1. Test the board-changing paths on a throwaway copy: forced import (backup SHA returned), auto-job start, status,
   log and cancel on the job path.
2. Merge, tag and release as in the 3.2.209 note (gitleaks on the release zip and `.eext`, with a planted positive
   control).

Traps:

- Test fixtures and these notes stay synthetic: no real board names, parts or designators in this public repo.
- One EasyEDA call at a time; never run exports, saves or DRC in parallel.
- `pcb_import_changes` with `force` now changes the board on 4.1. Only on a copy, and only with a backup.
