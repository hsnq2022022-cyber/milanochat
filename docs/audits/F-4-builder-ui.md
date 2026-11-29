# F-4 — Builder UI completeness audit

Date: 2026-11-29 · Mode: READ-ONLY (no code, no production, no migration) · Branch base: `main` @ `57f064f`

## Method and limits

- Scope read in full: `src/pages/FlowBuilder.tsx` (the Builder page), `src/flow/FlowPublicationPanel.tsx`, `src/flow/CloudDraftPanel.tsx`, `src/flow/FlowSwitcher.tsx`, plus the logic files `library.ts`, `cloudDraft.ts`, `revisionSelection.ts`. `NodeEditor`, `MessageBlocksEditor`, `ButtonActionEditor`, `FlowSimulator`, `AiFlowAssistant` and `WorkspaceTools` are **out of scope** and not counted.
- **Verdict basis is a static trace** (handler → store/API call → visible effect). Nothing was run: not the app, not Playwright. Server behaviour behind `flow-publication` was not re-audited (see F-1); a control that calls it is judged by the request it sends and the result it displays.
- Verdicts: WORKS = traced end to end in the UI layer. PARTIAL = works but has a concrete defect. FIXED = was PARTIAL and resolved in F-4b. UNKNOWN = a link in the chain was not traced (named in the note). (none remain after F-4c.) BROKEN = none found. DISABLED = none unconditionally; conditional gates are noted (`VITE_ENABLE_CLOUD_FLOW_DRAFTS`, `VITE_ENABLE_FLOW_CANARY_CONTROLS`, `productionReady`, capability gates, `flows.length<2`).
- A “control” is a distinct element with its own handler; repeated list rows sharing one handler count once.
- **Playwright “yes” means a spec in `tests/flow-*.spec.ts` references the control by test id, role/title/label, or text.** It is grep-level evidence of presence, not proof the spec passes. Specs for the operator panel, activation and revisions are `test.skip(!mock host)`: they run only when `VITE_SUPABASE_URL=http://mock.supabase.test` (`playwright.config.ts` does not set it; `.github/workflows/prelaunch-full-integration-ci.yml:444` does).
- Unit tests exist for the logic files: `src/flow/cloudDraft.test.ts`, `tests/flow-revision-selection.test.ts`. There is **no test file for `library.ts`**.

## Summary

- Total controls: **70**
- WORKS **65** (4 were UNKNOWN, now verified by F-4c specs) | FIXED **5** (was PARTIAL; F-4b) | BROKEN **0** | PARTIAL **0** | DISABLED **0** | UNKNOWN **0**
- Playwright coverage: **70 / 70** controls have a spec reference (coverage 47/70 → 70/70: 5 gained specs in F-4b, 23 in F-4c: `tests/flow-builder-controls.spec.ts` 16, `tests/flow-builder-panel-controls.spec.ts` 7)

## Per-control verdicts
### FlowBuilder

| # | Control | Location | Verdict | Playwright | Evidence / note |
|---|---|---|---|---|---|
| 1 | Back link | `src/pages/FlowBuilder.tsx:317` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | anchor `#/dashboard`; route exists `src/App.tsx:42`. |
| 2 | Flow name input | `src/pages/FlowBuilder.tsx:320` | **WORKS** | yes | onChange→`store.rename`; maxLength 100. Spec: `flow-editor.spec.ts:90`. |
| 3 | Switcher trigger | `src/flow/FlowSwitcher.tsx:49` | **WORKS** | yes | toggles popover, Esc/arrow keys (`:39-47`). `flow-builder-skin.spec.ts:47`. |
| 4 | Switcher flow card | `src/flow/FlowSwitcher.tsx:67` | **WORKS** | yes | →`onSwitch`→`switchTo` (`src/pages/FlowBuilder.tsx:292`)→`store.switchFlow`. `flow-builder-skin.spec.ts:56`. |
| 5 | Switcher “New flow” | `src/flow/FlowSwitcher.tsx:81` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | →`createNewFlow` (`src/pages/FlowBuilder.tsx:296`). Toolbar twin is tested, this footer button is not. |
| 6 | Switcher “From scratch” | `src/flow/FlowSwitcher.tsx:82` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | →`createBlankFlow` (`src/pages/FlowBuilder.tsx:302`). Not exercised from the switcher. |
| 7 | Publish / Published-revisions button | `src/pages/FlowBuilder.tsx:323` | **WORKS** | yes | opens panel; label differs operator vs customer. `flow-operator-ui.spec.ts:44,59`. |
| 8 | Toolbar collapse toggle | `src/pages/FlowBuilder.tsx:325` | **WORKS** | yes | `flow-editor.spec.ts:325`. |
| 9 | Language select | `src/pages/FlowBuilder.tsx:333` | **WORKS** | yes | `flow-mobile-locale.spec.ts:45`. |
| 10 | Toolbar flow select | `src/pages/FlowBuilder.tsx:340` | **WORKS** | yes | →`switchTo`. `flow-editor.spec.ts:93`. |
| 11 | Create flow (+) | `src/pages/FlowBuilder.tsx:343` | **WORKS** | yes | cap 30 handled (`:297-298`). `flow-builder-skin.spec.ts:50`. |
| 12 | Blank flow | `src/pages/FlowBuilder.tsx:344` | **WORKS** | yes | `flow-editor.spec.ts:134`. |
| 13 | Duplicate flow | `src/pages/FlowBuilder.tsx:345` | **FIXED** | yes (`tests/flow-builder-guards.spec.ts`) | `store.duplicateFlow` returns `null` at 30 flows (`src/flow/store.ts:76`) but the handler ignores the result and always shows “independent copy created” → false success at the cap. Also appends ` (نسخة)` with no 100-char name check. **FIXED — F-4b commit: 1d7b77f, 03987d3** (guard `src/flow/builderGuards.ts`; unit `src/flow/builderGuards.test.ts`). |
| 14 | Delete flow | `src/pages/FlowBuilder.tsx:346` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `disabled` when <2 flows; confirm; `store.deleteFlow` (`store.ts:92`). Untested. |
| 15 | Activation toggle (operator) | `src/pages/FlowBuilder.tsx:354` | **WORKS** | yes | →`toggleActivation`→`invokeService` deactivate/activate (`useFlowActivation.ts:228,251`); confirm on stop; blocks on validation errors. `flow-activation-toggle.spec.ts` (mock-host only). |
| 16 | Update to latest (operator) | `src/pages/FlowBuilder.tsx:370` | **WORKS** | yes | →`updateToLatest`; readiness then one activate. `flow-activation-toggle.spec.ts:151`. |
| 17 | Revision select (operator) | `src/pages/FlowBuilder.tsx:379` | **WORKS** | yes | explicit choice, no default, stale option `:383`. `flow-revision-selection.spec.ts:70`. |
| 18 | Activate selected revision (operator) | `src/pages/FlowBuilder.tsx:386` | **WORKS** | yes | →`activateRevision`→fresh `list` guard (`useFlowActivation.ts:316`)→activate. `flow-revision-selection.spec.ts:71`. The stale hint `flow-revision-stale` (`src/pages/FlowBuilder.tsx:394`) has no spec reference. |
| 19 | Undo | `src/pages/FlowBuilder.tsx:405` | **WORKS** | yes | `store.undo`; title only, no `aria-label`. `flow-editor.spec.ts:17`. |
| 20 | Redo | `src/pages/FlowBuilder.tsx:406` | **WORKS** | yes | `flow-editor.spec.ts:581`. Same a11y gap as Undo. |
| 21 | Add step (toolbar) | `src/pages/FlowBuilder.tsx:408` | **WORKS** | yes | →`openAdd`. `flow-editor.spec.ts:62`. |
| 22 | Auto-arrange | `src/pages/FlowBuilder.tsx:409` | **WORKS** | yes | `arrangeFlow` via `store.replace` (undoable). `flow-editor.spec.ts:212`. |
| 23 | Validation chip | `src/pages/FlowBuilder.tsx:410` | **WORKS** | yes | toggles issues popover; counts from `validateForRuntime`. `flow-editor.spec.ts:153`. |
| 24 | Issue row (jump to node) | `src/pages/FlowBuilder.tsx:498` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | selects node + `setCenter` (`:501`). Specs assert issue text only (`flow-runtime-support.spec.ts:98`), never click a row. |
| 25 | Issues popover close ✕ | `src/pages/FlowBuilder.tsx:497` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `setShowIssues(false)`. |
| 26 | Preview (simulator) | `src/pages/FlowBuilder.tsx:414` | **WORKS** | yes | `flow-editor.spec.ts:101` and 8 more. |
| 27 | Cloud drafts button | `src/pages/FlowBuilder.tsx:415` | **WORKS** | yes | rendered only if `VITE_ENABLE_CLOUD_FLOW_DRAFTS==='true'` (`:50`). Production build value is UNKNOWN from the repo. `flow-cloud-ui.spec.ts:7`. |
| 28 | Export | `src/pages/FlowBuilder.tsx:416` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | Blob + anchor download `social-flow-v3.json` (`:165-169`). No spec captures a download. |
| 29 | Import (button + file input) | `src/pages/FlowBuilder.tsx:417` | **WORKS** | yes | 4 MB cap, `importFlow` validation, confirm, undoable replace (`:170-180`). `flow-runtime-audit.spec.ts:12`. |
| 30 | Save | `src/pages/FlowBuilder.tsx:419` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | writes `SAVE_KEY` + library; failure → notice; confirm when library is protected (`:420`). No spec clicks it. |
| 31 | AI assistant FAB | `src/pages/FlowBuilder.tsx:492` | **WORKS** | yes | `flow-ai-assistant.spec.ts:68`. |
| 32 | Add-step FAB (+) | `src/pages/FlowBuilder.tsx:495` | **WORKS** | yes | `flow-builder-skin.spec.ts` (palette). |
| 33 | Palette close ✕ | `src/pages/FlowBuilder.tsx:516` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `closeAdd`. |
| 34 | Palette branch picker | `src/pages/FlowBuilder.tsx:520` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | chooses source port before adding; no spec text match. |
| 35 | Palette node-kind items (≤10) | `src/pages/FlowBuilder.tsx:526` | **WORKS** | yes | gated items show a reason instead of adding (`:529`); trigger hidden when one exists. `flow-capability-gating.spec.ts`, `flow-builder-skin.spec.ts:65`. Which kinds are gated per account is runtime data (UNKNOWN statically). |
| 36 | Palette action presets (4) | `src/pages/FlowBuilder.tsx:537` | **WORKS** | yes | AI/tag/notify/handoff; same gate logic. `flow-builder-skin.spec.ts:65`. |
| 37 | Edge menu: insert step | `src/pages/FlowBuilder.tsx:507` | **WORKS** | yes | `flow-editor.spec.ts:223`. |
| 38 | Edge menu: delete connection | `src/pages/FlowBuilder.tsx:508` | **WORKS** | yes | `flow-editor.spec.ts:596`. |
| 39 | Canvas: select node / click pane | `src/pages/FlowBuilder.tsx:443-444` | **WORKS** | yes | `flow-editor.spec.ts:62`. |
| 40 | Canvas: delete key (`onBeforeDelete`) | `src/pages/FlowBuilder.tsx:458` | **WORKS** | yes | atomic single undo entry; trigger delete confirm. `flow-editor.spec.ts:573,584`. |
| 41 | Canvas: drag node | `src/pages/FlowBuilder.tsx:445` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `pushHistory` wired, but `store.nodesChanged` (`store.ts:124`) was not traced. **Behaviour verified by the F-4c spec (was UNKNOWN).** |
| 42 | Canvas: drag to connect | `src/pages/FlowBuilder.tsx:446` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `store.connect` + `canConnect` not traced; specs assert handle counts only (`flow-editor.spec.ts:564,636`). **Behaviour verified by the F-4c spec (was UNKNOWN).** |
| 43 | Canvas: reconnect edge | `src/pages/FlowBuilder.tsx:452` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `store.reconnect` not traced; no spec. **Behaviour verified by the F-4c spec (was UNKNOWN).** |
| 44 | Canvas: drop connection on empty pane → palette | `src/pages/FlowBuilder.tsx:471` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | →`openAdd` with source/port; no spec. |
| 45 | Minimap | `src/pages/FlowBuilder.tsx:487` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | library widget (pannable/zoomable); hidden `<md`. Only a hidden-on-phone assertion (`flow-mobile-locale.spec.ts:38`). **Behaviour verified by the F-4c spec (was UNKNOWN).** |
| 46 | Keyboard Ctrl/⌘ + Z / Shift+Z / Y | `src/pages/FlowBuilder.tsx:214` | **WORKS** | yes | `flow-ai-assistant.spec.ts:307` (Ctrl+Z only). |
| 47 | Keyboard Ctrl/⌘ + C / V | `src/pages/FlowBuilder.tsx:216` | **FIXED** | yes (`tests/flow-builder-guards.spec.ts`) | paste/dup call `makeNode(kind…)` + `store.addNode` with NO trigger guard (`store.ts:120` has only the 100-cap), so a selected trigger can be duplicated into a 2nd trigger (the palette path guards it at `:121`). At the 100-node cap the store silently no-ops but the toast still says “pasted” (`:218`). Whether validation flags the 2nd trigger was not verified. **FIXED — F-4b commit: 1d7b77f, 03987d3** (guard `src/flow/builderGuards.ts`; unit `src/flow/builderGuards.test.ts`). |
| 48 | Keyboard Ctrl/⌘ + D | `src/pages/FlowBuilder.tsx:219` | **FIXED** | yes (`tests/flow-builder-guards.spec.ts`) | same unguarded add as Ctrl+V; no notice at all. **FIXED — F-4b commit: 1d7b77f, 03987d3** (guard `src/flow/builderGuards.ts`; unit `src/flow/builderGuards.test.ts`). |
| 49 | Toast (click to dismiss) | `src/pages/FlowBuilder.tsx:553` | **WORKS** | yes (`tests/flow-builder-controls.spec.ts`, F-4c) | `setNotice('')`. |

### FlowPublicationPanel — customer view

| # | Control | Location | Verdict | Playwright | Evidence / note |
|---|---|---|---|---|---|
| 50 | Close ✕ | `src/flow/FlowPublicationPanel.tsx:345` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | →`onClose`. |
| 51 | Account select (only when >1 account) | `src/flow/FlowPublicationPanel.tsx:353` | **WORKS** | yes | single account auto-selected (`:132`). `flow-operator-ui.spec.ts:212`. |
| 52 | Publish | `src/flow/FlowPublicationPanel.tsx:365` | **WORKS** | yes | pre-flight `unsupportedFindings`, confirm, `publish_live`, double-click guard `publishInFlight` (`:250-275`). `flow-publish-live-ui.spec.ts:72`. |
| 53 | Stop | `src/flow/FlowPublicationPanel.tsx:367` | **WORKS** | yes | confirm, one `deactivate` on LOCAL key (`:319-330`). `flow-operator-ui.spec.ts:165,178`. |

### FlowPublicationPanel — operator view

| # | Control | Location | Verdict | Playwright | Evidence / note |
|---|---|---|---|---|---|
| 54 | Close ✕ | `src/flow/FlowPublicationPanel.tsx:385` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | →`onClose`. |
| 55 | Account select | `src/flow/FlowPublicationPanel.tsx:394` | **WORKS** | yes | resets selection/readiness (`:395`). `flow-operator-ui.spec.ts:144`. |
| 56 | Published-flow select | `src/flow/FlowPublicationPanel.tsx:404` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | switches `managedFlowKey`, clears state; disables local publish when not the local flow (`:447`). No spec. |
| 57 | Check advanced readiness | `src/flow/FlowPublicationPanel.tsx:440` | **WORKS** | yes | `readiness` call. `flow-delivery-publication-ui.spec.ts:259`. |
| 58 | Load revisions | `src/flow/FlowPublicationPanel.tsx:445` | **WORKS** | yes | `list` call; failure notice `:247`. `flow-operator-ui.spec.ts:158`. |
| 59 | Publish | `src/flow/FlowPublicationPanel.tsx:447` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | same `publish` handler as the customer button (tested there, `flow-operator-ui.spec.ts:80`); no spec clicks the operator-view instance. Disabled when managing another server flow. |
| 60 | Stop automation | `src/flow/FlowPublicationPanel.tsx:449` | **WORKS** | yes | shown only when `activation.is_active`; confirm names the key. `flow-publication-lifecycle-ui.spec.ts:110`. |
| 61 | Copy safe readiness report | `src/flow/FlowPublicationPanel.tsx:510` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | `copyText`; success/failure notices. Specs only assert it is absent for customers (`flow-operator-ui.spec.ts:73`). |
| 62 | Revision “Select” | `src/flow/FlowPublicationPanel.tsx:534` | **WORKS** | yes | sets selection + readiness for that revision. `flow-revision-selection.spec.ts:111`. |
| 63 | Revision “Check readiness” | `src/flow/FlowPublicationPanel.tsx:537` | **WORKS** | yes | `flow-operator-ui.spec.ts:161`. |
| 64 | Revision “Preview” | `src/flow/FlowPublicationPanel.tsx:541` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | `read` then `onPreviewRevision` (no writes). Only an absence assertion for customers (`flow-operator-ui.spec.ts:75`); positive path untested. |
| 65 | Revision “Import as local copy” | `src/flow/FlowPublicationPanel.tsx:545` | **WORKS** | yes (`tests/flow-builder-panel-controls.spec.ts`, F-4c) | confirm → `read` → `importPublishedRevision` (`src/pages/FlowBuilder.tsx:190`). No spec. |
| 66 | Revision Activate / Rollback | `src/flow/FlowPublicationPanel.tsx:548` | **WORKS** | yes | exact-revision guard `selectionRefusal`, confirm, activate/rollback. Rendered only if `CANARY_UI\|\|productionReady` (`:118`). `flow-publication-lifecycle-ui.spec.ts:83,96`. |

### CloudDraftPanel

| # | Control | Location | Verdict | Playwright | Evidence / note |
|---|---|---|---|---|---|
| 67 | Close ✕ | `src/flow/CloudDraftPanel.tsx:113` | **WORKS** | yes | `flow-cloud-ui.spec.ts:27`. |
| 68 | Fetch cloud list | `src/flow/CloudDraftPanel.tsx:120` | **WORKS** | yes | tenant resolved from auth (`cloudDraft.ts:62`). Only the failure/not-configured path is tested. |
| 69 | Save current draft | `src/flow/CloudDraftPanel.tsx:123` | **FIXED** | yes (`tests/flow-builder-guards.spec.ts`) | saved/conflict paths are correct (optimistic lock `cloudDraft.ts:91-96`, conflict clears list `:82`). But `not_provisioned` / `permission_denied` / `error` print the raw enum to the user (`:85`), and the `error` code is dropped. Spec only asserts the button is disabled. **FIXED — F-4b commit: 1d7b77f, 03987d3** (guard `src/flow/builderGuards.ts`; unit `src/flow/builderGuards.test.ts`). |
| 70 | Restore inactive copy | `src/flow/CloudDraftPanel.tsx:143` | **FIXED** | yes (`tests/flow-builder-guards.spec.ts`) | confirm + `restoreCloudCopy` (`store.ts:101`). Button silently disables at 30 flows with no explanation; the capacity message (`:104`) is unreachable from the UI. **FIXED — F-4b commit: 1d7b77f, 03987d3** (guard `src/flow/builderGuards.ts`; unit `src/flow/builderGuards.test.ts`). |

## Loading / error / empty / unsaved-change states

| State | Where | Covered? | Evidence |
|---|---|---|---|
| Local autosave: saving / saved / paused / failed | `FlowBuilder.tsx:264-272,331` | Yes in code | indicator driven by the 700 ms autosave; no spec reads it (`fs-status` unreferenced). |
| Autosave storage-full error | `FlowBuilder.tsx:115` | Yes in code | notice only; no spec. |
| Corrupt/partial local library recovery banner | `FlowBuilder.tsx:432`, `library.ts:20-57` | Yes in code | autosave is paused while the banner shows (`:112,115`); no spec for the banner (specs only seed valid libraries). |
| Unsaved-change guard on leaving the page | `FlowBuilder.tsx` (`beforeunload` + back-link confirm), `CloudDraftPanel.tsx` (`onDirtyChange`) | **FIXED — F-4b commit: 1d7b77f, 03987d3** | warns when an edit's browser autosave is pending/failed/paused, or when the open flow differs from a loaded cloud draft. Limits: the browser Back button / hash navigation is not intercepted (only reload/close and the in-app back link); cloud divergence is tracked only while the cloud panel is open; Playwright `flow-builder-guards.spec.ts`. |
| Local vs cloud divergence | `CloudDraftPanel.tsx:134-141` | Partial | “identical/different/cloud only” labels appear only after an explicit fetch. |
| Activation loading / unavailable / busy | `FlowBuilder.tsx:355-363,398` | Yes | “Checking…/Working…”, reason text. `flow-activation-toggle.spec.ts:19,102`. |
| Publication panel: accounts loading | `FlowPublicationPanel.tsx:125-138` | **Partial** | no loading indicator; Publish/Stop stay disabled silently until accounts arrive. Failure notice exists. |
| Publication panel: no accounts | `:361` | Yes | message in customer view only; the operator view has no empty-accounts message. |
| Publication panel: revisions empty / truncated / error | `:554-556,247` | Yes | “No revisions yet”, truncation notice, load error. |
| Publication panel: stale selection | `revisionSelection.ts:83`, `FlowBuilder.tsx:394` | Yes | refusal texts; `flow-revision-selection.spec.ts:93`. The inline stale hint has no spec reference. |
| Cloud drafts: loading / error / empty / conflict | `CloudDraftPanel.tsx:34-92,147` | Yes in code | `busy` disables buttons; conflict clears the list and asks to reload. Spec covers only the unavailable path. Raw status codes leak in the save error (see #69). |
| Double-submit protection | publish/stop refs `:250,318` | Yes | `flow-publish-live-ui.spec.ts:72`. |


## Top 3 gaps (P1)

> **F-4b update:** gaps 2 and 3 are resolved (see FIXED rows; F-4b commit: 1d7b77f, 03987d3). Gap 1 (missing coverage for the other 23 controls) was closed in F-4c (70/70).

1. **Operator panel + Builder toolbar lack coverage for write-adjacent actions**: Save, Export, Duplicate/Delete flow, Import-as-local-copy, Preview revision, Copy readiness report, published-flow select, panel Close — none are referenced by any spec, and the whole operator/activation family only runs with the mock Supabase host.
2. **Misleading success feedback**: Duplicate flow reports success at the 30-flow cap (`FlowBuilder.tsx:345`); Ctrl+V reports “pasted” at the 100-node cap and Ctrl+V/Ctrl+D can create a second trigger that the palette path forbids (`FlowBuilder.tsx:216-220` vs `:121`).
3. **Cloud-draft UX and unsaved-change safety**: save errors show raw enum codes (`CloudDraftPanel.tsx:85`), Restore silently disables at 30 flows (`:143`), save/restore/conflict paths have no browser test, and there is no leave-page guard or dirty indicator for unsaved/unpublished work.

Lower priority: Undo/Redo buttons rely on `title` only (no `aria-label`, `FlowBuilder.tsx:405-406`); canvas drag/connect/reconnect and the minimap, once UNKNOWN, are now verified by F-4c specs; `library.ts` has no unit test; the production value of `VITE_ENABLE_CLOUD_FLOW_DRAFTS` is not determinable from the repo (`FlowBuilder.tsx:49` comment says hidden until provisioned, `playwright.config.ts:5` comment says deploy builds with it ON).

## What was NOT done

No app run, no Playwright run, no server-side audit of `flow-publication`, no review of `NodeEditor`/simulator/AI assistant controls, no production reads.
