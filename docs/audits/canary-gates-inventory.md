# Canary and feature gate inventory

Date: 2026-11-29 · Base: `main` @ `12d067b6` · Mode: READ-ONLY audit (docs only; nothing in `src/` or `supabase/functions/` was changed, no flag changed, no deploy)
Companion: `docs/decisions/ADR-011-canary-gate-model.md` (PROPOSED) · Proposed patches (not applied): `docs/audits/canary-gates-proposed-diffs/`

## 0. Corrections to the brief (read first)
1. **ADR-010 manages the switch (#3) and the registry (#2), not the secret (#1).** `FLOW_DURABLE_CANARY_ACCOUNT_ID` is an Edge env secret an Edge Function cannot write; ADR-010 decision 4 keeps that step manual ("partial" state accepted). The secret is therefore still the one fragmented control.
2. **"All 20 usages" of the secret is 15 reads and 14 `durableAccountAllowed` call sites** (10 read the env inline, 4 receive it as a parameter). Every one goes through the shared helper.
3. **No raw `===` comparison against a canary id remains in non-test code.** PR #234 converted `milan-api/index.ts:2934` and `:3328`. The source pin `tests/flow-durable-accounts.test.ts` ("every Edge Function use of the canary secret goes through durableAccountAllowed") prevents a regression. The "remove obsolete `===`" step has nothing left to remove.
4. **There is one hardcoded tenant id in code**, but it is not a Flow allowlist: a fallback tenant in `salla-webhook` (section 5, F1). It is a real finding.
5. **ADR-010's test mode does not by itself allow activation.** A tenant provisioned in test mode (`enabled`, `test_only=true`, `production_approved=false`) is refused by the Edge activation gate (423) unless the env test-canary triple names that exact tenant and account (section 3, note N1). This is the main interaction the new model must settle (question Q1).

## 1. Method, evidence and limits
- Every `FLOW_*` read in `supabase/functions/**` (non-test) was enumerated by grep, then each site was read for what it gates. SQL gates were read in `supabase/migrations/**`. Tests, docs and comments were excluded from counts.
- **Secret values cannot be read.** "Prod state" is `ON (inferred)` only where code returns 423 otherwise and a production HTTP 200 was observed for that code path in the last hour (workers: `flow-runtime-worker` and `flow-outbox-worker`, 2026-11-29). Otherwise it is `UNKNOWN`.
- Database gate state was read read-only (booleans and counts, no identifiers): global switch ON; 1 tenant switch row (enabled, production-approved, not test-only); 0 test-only tenants; 1 canary registry row (instagram); 1 active activation; 10 tenants opted in to inbound recovery (operator action earlier today).
- **Classes.** NECESSARY: stays, as a kill switch, rollout gate or safety prerequisite. DUPLICATE: the control itself answers a question another control already answers. OBSOLETE: replaced, or about to be, by something else; every OBSOLETE entry here is **conditional** on an operator answer and nothing is removed by this audit. Separately, section 4 lists **duplicate check clusters**: one control re-implemented by hand at several sites.

## 2. How the gates stack (instagram durable path)
```
event ─► FLOW_DURABLE_INGRESS_ENABLED ─► secret allowlist (C01) ─► [SQL] global switch, tenant switch (enabled, production_approved, test_only=false),
         registry row (tenant, account, platform), active activation ─► run ─► outbox effect
effect ─► FLOW_WORKERS_OPERATOR_RELEASE + FLOW_OUTBOX_SEND_ENABLED + FLOW_ATOMIC_CONSUME_READY (+ FIELD_ENCRYPTION_KEY)
        ─► per-feature: RICH_BUTTONS / INTERNAL_ACTIONS / MEDIA_SEND / SCHEDULER / AI_STEP+RAG / COMMENT_AUTOMATION / MULTICHANNEL
        ─► production gate again at send time (switches, registry, allowlist, credits, takeover)
activate (flow-publication) ─► production OR env test-canary; for durable also FLOW_DURABLE_ACTIVATION_READY + the chain above
```
The same account question is asked at ingress, activation, send, wake, internal effects and comments, each time re-reading the same flags.

## 3. Inventory of controls (38)
`Sites` are file:line of the gate evaluation (non-test). `Prod` = `ON (inferred)` / `UNKNOWN` / a database fact.

### 3.1 Environment flags and secrets
| ID | Control | What it gates | Sites | Prod | Class | Note |
|---|---|---|---|---|---|---|
| C01 | `FLOW_DURABLE_CANARY_ACCOUNT_ID` | Allowlist of channel account ids (one id or a comma list; fail closed if any entry is malformed; ceiling 200) | read at `flow-outbox-worker/index.ts:283,807`, `flow-publication/index.ts:273,320,411`, `activationGates.ts:144,165`, `flow-internal-worker/index.ts:34`, `flow-runtime-worker/index.ts:127`, `milan-api/commentIngress.ts:198`, `index.ts:2934,3328`, `flowDurableIngress.ts:884,896`, `flow-provisioning/index.ts:15`; helper checks also at `productionGate.ts:49`, `internalEffects.ts:230`, `eligibility.ts:71,130` | UNKNOWN (flows run, so non-empty) | **DUPLICATE** | Same question as the registry row (C34), kept on purpose as defense in depth. Only manual control left after ADR-010. Its 200-id ceiling exists only because it is an env string. |
| C02 | `FLOW_WORKERS_OPERATOR_RELEASE` (= `production-canary-approved`) | Master release of every worker, inbound recovery and durable activation | `flow-outbox-worker/index.ts:67`, `flow-runtime-worker/index.ts:45`, `internalEffects.ts:79`, `inboundRecovery.ts:93`, `flowDurableIngress.ts:838`, `activationGates.ts:145,166`, `flow-publication/index.ts:285,353` | ON (inferred) | NECESSARY | Kill switch for all workers. Spelled out inline at 9 sites (cluster D1). |
| C03 | `FLOW_DURABLE_INGRESS_ENABLED` | Durable ingress and comment ingress | `flowDurableIngress.ts:884,894`, `commentIngress.ts:177`, `activationGates.ts:143,164`, `flow-publication/index.ts:283,350` | UNKNOWN | NECESSARY | Ingress kill switch. |
| C04 | `FLOW_DURABLE_ACTIVATION_READY` | Allows ACTIVATING durable and comment flows (publication only, never the runtime) | `activationGates.ts:142,163`, `flow-publication/index.ts:282,351` | UNKNOWN | **OBSOLETE (conditional)** | A one-time stage gate ("after real provider integration passed"). Per-tenant approval now exists (`approve_production`) and a flow is already live. Becomes obsolete only if a global activation freeze is not wanted (Q3). |
| C05 | `FLOW_OUTBOX_SEND_ENABLED` | Outbox sending | `flow-outbox-worker/index.ts:68`, `flowDurableIngress.ts:839`, `activationGates.ts:146,167`, `flow-publication/index.ts:286,355` | ON (inferred) | NECESSARY | Send kill switch. |
| C06 | `FLOW_ATOMIC_CONSUME_READY` | Atomic credit debit prerequisite | `flow-outbox-worker/index.ts:69`, `flowDurableIngress.ts:839`, `activationGates.ts:147,168`, `flow-publication/index.ts:287,356` | ON (inferred) | NECESSARY | Billing safety. |
| C07 | `FLOW_DURABLE_SCHEDULER_ENABLED` | Delay wake scheduler | `flow-runtime-worker/index.ts:49`, `flowDurableIngress.ts:841`, `activationGates.ts:152`, `flow-publication/index.ts:290,354` | ON (inferred) | NECESSARY | Delay kill switch. |
| C08 | `FLOW_RICH_BUTTONS_ENABLED` | Quick-reply and website buttons | `flowDurableIngress.ts:78,842`, `flow-outbox-worker/index.ts:394,554`, `activationGates.ts:149`, `flow-publication/index.ts:289,357` | UNKNOWN | NECESSARY | Feature gate. |
| C09 | `FLOW_INTERNAL_ACTIONS_ENABLED` | tag / notify / handoff executor | `internalEffects.ts:78`, `flowDurableIngress.ts:364,843`, `activationGates.ts:150`, `flow-publication/index.ts:291,361` | UNKNOWN | NECESSARY | Feature gate. |
| C10 | `FLOW_MEDIA_SEND_ENABLED` | Image sends | `flow-outbox-worker/index.ts:406`, `mediaPolicy.ts:13`, `flowDurableIngress.ts:45`, `flow-runtime-worker/index.ts:218`, `activationGates.ts:140,193`, `flow-publication/index.ts:293,365` | OFF by decision (F-1) | NECESSARY | Intentionally OFF. Needs C11 as well. |
| C11 | `FLOW_ACTIVATION_CAPABILITIES` | Capability set granted to the env test-canary, and `message:image` for C10 | `activationGates.ts:139,193`, `flow-publication/index.ts:292,364` | UNKNOWN | NECESSARY | Two env values for one feature (image); stays while C16 exists. |
| C12 | `FLOW_AI_STEP_ENABLED` | AI step (with C13) | `flow-outbox-worker/aiStep.ts:33`, `capabilities.ts:26` | UNKNOWN | NECESSARY | Feature gate. |
| C13 | `FLOW_RAG_ENABLED` | Knowledge answers; also required for the AI step | `aiStep.ts:33`, `flow-outbox-worker/index.ts:424` | UNKNOWN | NECESSARY | Feature gate. |
| C14 | `FLOW_MULTICHANNEL_ENABLED` | WhatsApp and Facebook in the durable path and sending | `flowDurableIngress.ts:100`, `flow-outbox-worker/index.ts:289,377,408`, `productionGate.ts:25`, `commentIngress.ts:179`, `flow-publication/index.ts:51` | UNKNOWN (OFF by default) | NECESSARY | Read inline at 5 sites plus one helper (cluster D3). |
| C15 | `FLOW_COMMENT_AUTOMATION_ENABLED` | Comment-triggered flows | `commentIngress.ts:51,176`, `flow-outbox-worker/index.ts:133`, `flow-publication/index.ts:50` | UNKNOWN | NECESSARY | Feature gate. |
| C16 | `FLOW_PUBLICATION_CANARY_READY` / `_TENANT_ID` / `_ACCOUNT_ID` | Env test-canary: lets ONE tenant/account activate non-production flows | `activationGates.ts:75-77` (`testCanaryArmed`, `serverPublicationValidation.ts`) | UNKNOWN | **OBSOLETE (conditional)** | Meant to be superseded by DB test mode (`test_only`), but the Edge gate does not honor `test_only` today (N1). Obsolete only after question Q1 is answered and a gate change is approved. |
| C17 | `FLOW_MESSAGE_SCOPE_REQUIRED` | Requires `messageScope` on a message trigger at activation (rollback exempt) | `activationGates.ts:121` | UNKNOWN (OFF by default) | NECESSARY | Policy toggle. |
| C18 | `FLOW_RUNTIME_MODE` | `off` = emergency override of every flow; `message_only` = V2 on non-Instagram platforms | `flowPrepareMessage.ts:18,65`, `milan-api/index.ts:2080` | UNKNOWN | NECESSARY | `off` is a kill switch. `message_only` overlaps C14's reach for V2 (Q4). |
| C19 | `FLOW_SHADOW_MODE` (`observe`) | Observe-only shadow evaluation, no sending | `milan-api/index.ts:2209` | UNKNOWN | **OBSOLETE (conditional)** | Rollout-era observability. Obsolete if unset in production (Q4). |
| C20 | `FLOW_INBOUND_RECOVERY_ENABLED` | Inbound recovery sweeper | `inboundRecovery.ts:92` | **ON** (set by the operator today) | NECESSARY | Kill switch. Also needs C02. |
| C21 | `FLOW_META_RECEIPTS_ENABLED` | Store signed Meta delivery receipts | `milan-api/index.ts:3170` | UNKNOWN | NECESSARY | Feature gate, default OFF. |
| C22 | `FLOW_WAKE_MAX_OVERDUE_MINUTES` | Wake overdue guard threshold (ADR-003 deferred) | `flow-runtime-worker/index.ts:81`, `overdueGuard.ts:36` | UNKNOWN | NECESSARY | A threshold, not a gate. |
| C23 | `FLOW_OPERATOR_USER_IDS` | Operator identity allowlist (auth, not a canary) | `flow-publication/operatorAuth.ts`, `flow-provisioning/handler.ts` | set | NECESSARY | Single trust anchor for operator actions. |
| C24 | `FLOW_STAFF_INBOX_ENABLED` | Staff inbox | `flow-staff-inbox/index.ts:24` | UNKNOWN (OFF by default) | NECESSARY | Feature gate. |
| C25 | `FLOW_DELIVERY_REVIEW_ENABLED` | Delivery review (ON unless `false`) | `flow-delivery-review/index.ts:18` | UNKNOWN | NECESSARY | Inverted kill switch. |
| C26 | `FLOW_AI_BUILDER_ENABLED` (+ `_MODEL`) | AI flow generator | `generate-flow/handler.ts:130` | UNKNOWN | NECESSARY | Feature gate, not a canary gate. |

### 3.2 Browser build flags (UI only; the server decides)
| ID | Control | What it gates | Sites | Prod | Class | Note |
|---|---|---|---|---|---|---|
| C27 | `VITE_ENABLE_CLOUD_FLOW_DRAFTS` | Cloud draft panel | `src/pages/FlowBuilder.tsx:50` | UNKNOWN | NECESSARY | UI feature gate. |
| C28 | `VITE_ENABLE_FLOW_CANARY_CONTROLS` | Shows activation controls without `productionReady` | `FlowPublicationPanel.tsx:88,118` | UNKNOWN | **OBSOLETE (conditional)** | UI hint only, superseded by the server's `operator_status` and `canActivate` (F-1: "UI constraint, the server is the authority"). Obsolete if unset (Q4). |
| C29 | `VITE_ENABLE_FLOW_PUBLICATION_PREVIEW` (default ON, `false` = off) | Publish panel | `FlowBuilder.tsx:53` | UNKNOWN | NECESSARY | UI kill switch. |

### 3.3 Database gates
| ID | Control | What it gates | Sites | Prod | Class | Note |
|---|---|---|---|---|---|---|
| C30 | `automation_flow_global_switch.enabled` | Whole Flow system | SQL RPCs, `activationGates.ts:80`, workers | **ON** | NECESSARY | Global kill switch. |
| C31 | `automation_flow_tenant_switches.enabled` | Per tenant | SQL RPCs, workers, `activationGates.ts:82` | 1 tenant enabled | NECESSARY | Written by provisioning (ADR-010). |
| C32 | `…tenant_switches.production_approved` | Per-tenant production approval | same | 1 approved | NECESSARY | Now written only by `approve_production`. |
| C33 | `…tenant_switches.test_only` | Test vs production routing (V2 vs durable) | `flow_claim_inbound*`, outbox, 13 migrations | 0 test-only | NECESSARY | Consumed by SQL almost everywhere, by the Edge activation gate nowhere (N1). |
| C34 | `automation_flow_canary_accounts` | Registry of (tenant, account, platform) | `_shared/durableRegistry.ts`, `flow_claim_inbound_durable` | 1 row (instagram) | NECESSARY | Written by provisioning (ADR-010). Single implementation (`registryGate.ts` only re-exports it). |
| C35 | `automation_flow_activations.is_active` | Which revision is live | RPCs, workers | 1 active | NECESSARY | |
| C36 | `automation_inbound_recovery_tenants` | Per-tenant recovery opt-in | `inboundRecovery.ts`, `flow_inbound_recovery_lease` | 10 enabled | NECESSARY | |
| C37 | Account and tenant business state: `tenants.is_active`, `channel_accounts.is_active/agent_enabled/auto_reply`, credits, takeover | Pauses | everywhere | n/a | NECESSARY | Business state, not rollout state. |

### 3.4 Hardcoded checks
| ID | Control | Where | Prod | Class | Note |
|---|---|---|---|---|---|
| C38 | Hardcoded fallback tenant id in the Salla webhook | `supabase/functions/salla-webhook/index.ts:92` | 1 Salla channel account exists in production and it is on that tenant | **OBSOLETE (unsafe)** | Finding F1, section 5. |

**Totals: 38 controls. NECESSARY 32 · OBSOLETE 5 (C04, C16, C19, C28, C38; all conditional on an operator answer) · DUPLICATE 1 (C01).**

Notes
- **N1.** `evaluateActivationGates` (`activationGates.ts:75-100`) allows activation only if the env test-canary matches (`canary`) or the tenant is production-approved (`production`); otherwise 423. The database RPC `flow_activate_revision` accepts `test_only OR production_approved` (`20261115170000_flow_publication_rpcs.sql:218`), so the Edge layer is stricter than the database. Result: **a tenant in ADR-010 test mode cannot activate a flow** unless the env triple names it.
- **N2.** Wake (`eligibility.ts:62`) is still Instagram-only. That is a functional limit (F-1), not a safety gate; unchanged.
- **N3.** `FIELD_ENCRYPTION_KEY` is a prerequisite checked next to the gates, not a gate.

## 4. Duplicate check clusters (same check hand-written at several sites)
| ID | The repeated check | Sites | Risk of drifting | Proposal |
|---|---|---|---|---|
| D1 | `FLOW_WORKERS_OPERATOR_RELEASE === "production-canary-approved"` spelled inline | 9 (C02) | A typo or a changed value in one site silently opens or closes that worker only | **P1**: one helper, patch verified |
| D2 | The worker-ready conjunction: release + outbox + atomic debit + encryption key | `flow-outbox-worker/index.ts:67-69`, `flowDurableIngress.ts:838-840`, `activationGates.ts:145-148` (twice), `flow-publication/index.ts:285-288,353-358` | Same as D1, for four flags | P1b (after P1): `workersReady(get)` |
| D3 | `FLOW_MULTICHANNEL_ENABLED === "true"` | 5 inline sites plus the `multichannelEnabled()` helper | Two ways to read one flag | P1b: reuse one reader |
| D4 | The activation gate chain re-derived in the reporting actions | `capabilities` (`index.ts:273-295`), `readiness` (`:320-366`), `catalog` (`:411`) rebuild the same inputs as `activationGates.ts` | A report can disagree with the real decision after a change to only one copy | P4 (later): feed all four from one snapshot |
| D5 | Per-feature needs (buttons, scheduler, internal) checked against flags | `activationGates.ts:149-152`, `durableWorkerGatesOpen` (`flowDurableIngress.ts:836-846`), readiness inputs | Same | P4 |

Note on intent: the pin tests `flow-worker-operator-release.test.ts`, `flow-outbox-ai-retry.test.ts` and `flow-advanced-readiness.test.ts` **deliberately pin the gate text and its order inline** (gate after auth, before any DB access or send). The owners chose visible, per-function gates. Each Edge Function must still run its own check; P1 removes the text duplication, not the per-function check or its ordering.

## 5. Findings
- **F1 — Hardcoded fallback tenant in `salla-webhook` (`index.ts:92`).** On `app.store.authorize`, if no tenant matches the merchant email, the merchant's encrypted Salla token is upserted onto the tenant `e4318f83-…` ("developer account as a trial fallback"). The upsert key is `(tenant_id, channel)`, so every unmatched merchant **overwrites the previous one's credentials** on that tenant, and mixes a merchant's credentials into another tenant. The webhook is HMAC-signed, so only Salla can trigger it. Production today: 1 Salla channel account, on that tenant (cannot tell from counts whether it is a genuine match or the fallback). Not a Flow gate; included because it is the only hardcoded tenant in code. Sensitive area (integration, tenant isolation); a fix needs its own review. Proposed patch: P2.
- **F2 — The activation gate is stricter than the database for test-only tenants (N1).** See Q1.
- **F3 — Registry check is not duplicated.** `registryGate.ts` re-exports `_shared/durableRegistry.ts`; there is one implementation. No action.

## 6. Proposed cleanup (NOT applied; waiting for operator approval)
| # | Change | Removes | Needs | Verified |
|---|---|---|---|---|
| P1 | `_shared/workerRelease.ts` with `workersReleased(get)`; replace the 9 inline copies; update 3 pin tests so they pin the helper call and its position, plus one test that the literal exists once, in the helper | 9 duplicated checks (D1) | Operator OK (Q6) | In a scratch copy: patch applies cleanly (`git apply --check`); all 118 TypeScript suites pass except the same 7 that fail on `main` (missing Deno runtime). Patch: `canary-gates-proposed-diffs/P1-worker-release-helper.diff` |
| P1b | `workersReady(get)` and one multichannel reader (D2, D3) | ~10 more sites | After P1 | Not prototyped |
| P2 | Remove the hardcoded Salla fallback: unmatched merchants are ignored and logged, nothing stored | C38 / F1 | Operator decision (Q5) and a security review | Patch applies (`git apply --check`); not tested. `P2-salla-fallback-tenant.diff` |
| P3 | Let the activation gate accept DB `test_only` tenants (`enabled AND test_only`) with the basic capability set, then retire `FLOW_PUBLICATION_CANARY_*` | C16 (3 env vars) | Q1 | Design only |
| P4 | One typed gate snapshot (`readGates(get)`) shared by activation, capabilities, readiness, catalog and the workers (D4, D5) | the re-derivations | After P1/P1b | Design only |
| P5 | Read the allowlist from the database (the registry) instead of the env secret; keep the secret as an optional extra narrowing | C01 and its 200-id ceiling; the last manual step of ADR-010 | Q2; touches 14 call sites in 7 functions | Design only |
| P6 | Retire `FLOW_DURABLE_ACTIVATION_READY`, `FLOW_SHADOW_MODE`, `VITE_ENABLE_FLOW_CANARY_CONTROLS` | C04, C19, C28 | Q3, Q4 | Design only |

Nothing safe to delete today without a decision: **0 gates are removable unconditionally**. What is removable without a behavior change is the textual duplication (P1).

## 7. Operator questions
1. **Q1 — Test mode and activation.** Should the Edge activation gate accept database test-mode tenants (`enabled AND test_only`) so ADR-010's test mode can actually activate a flow, replacing the single-tenant env test-canary (C16)? Today test mode can register and approve but not activate.
2. **Q2 — Allowlist source.** Keep `FLOW_DURABLE_CANARY_ACCOUNT_ID` as a deliberate second gate, or approve P5 (DB allowlist, removes the manual step and the 200-id ceiling)?
3. **Q3 — Activation freeze.** Is a global "no new durable activations" switch (`FLOW_DURABLE_ACTIVATION_READY`) still wanted now that each tenant needs `approve_production`?
4. **Q4 — Legacy values.** Please confirm in the Edge secrets: are `FLOW_SHADOW_MODE`, `FLOW_RUNTIME_MODE=message_only` and `VITE_ENABLE_FLOW_CANARY_CONTROLS` unset or in use? I cannot read them.
5. **Q5 — Salla fallback.** Approve removing the hardcoded fallback tenant (P2)? How should an unmatched Salla merchant be linked (manual operator action)? Is the single existing Salla account intended?
6. **Q6 — Visible gates.** The repo pins the worker-release gate text inline in each worker. Do you accept moving that pin to a single helper (P1), keeping the order guarantees?

## 8. Task D: Salla investigation (READ-ONLY, 2026-11-29)
Scope: read `supabase/functions/salla-webhook/index.ts` (121 lines) and run two aggregate-only `SELECT`s on production (no ids, tokens, emails or message data). Nothing was written, deployed or changed.

### 8.1 Production counts (evidence: `channel_accounts`, `tenants`)
| Question | Result |
|---|---|
| Salla channel accounts in production | **1** (1 active) |
| On the hardcoded fallback tenant (`index.ts:92`) | **1** (0 on other tenants) |
| First created / last updated | both **2026-10-24** (one authorize event; never overwritten since) |
| Is the fallback tenant a real tenant? | Yes: exists, active, created 2026-09-05, one of 10 tenants, has a flow switch row |
| Channels on the fallback tenant | salla 1, facebook 1, whatsapp 1, instagram 1 (the developer's own all-channel tenant) |

**Not provable from counts:** whether that single row came from an email match or from the fallback. The payload email was not stored. Both are plausible, because the tenant looks like the developer's own account. UNKNOWN, and not resolvable without the merchant's identity (operator knowledge). Handoff states no customers exist, so no third-party merchant is known to be affected.

### 8.2 Webhook behaviour (evidence: `salla-webhook/index.ts`)
- **HMAC (lines 40-60):** HMAC-SHA256 of the raw body with `SALLA_WEBHOOK_SECRET`, compared with the `x-salla-signature` header, lowercased, constant-time compare after an equal-length check. Missing secret, URL or service key returns 500 (fail closed); missing or wrong signature returns 401. **No timestamp or replay protection** (a captured signed body can be replayed): UNKNOWN whether Salla sends a timestamp or nonce header; the code does not read one.
- **Events handled:** `app.store.authorize` (store the encrypted token) and `app.uninstalled` (delete). Everything else returns 200 `ok`.
- **Tenant resolution (lines 80-92):** `tenants.email = payload merchant email`, via `.maybeSingle()`. No match, **or a query error (for example two tenants with the same email)**, leaves `tenantId` null, and the code then uses the hardcoded tenant `e4318f83-...`.
- **Write (lines 94-108):** `upsert` on `(tenant_id, channel)`, so every unmatched merchant **overwrites the previous one's token and `external_id`** on the fallback tenant, and the row carries `platform:"whatsapp"` "to pass a constraint".
- **Log (line 110):** the tenant id is written to the function log on success.
- **Email trust:** the match uses an email taken from the signed payload. Whether Salla verifies a merchant's email before it is sent is UNKNOWN. If it does not, a merchant could register an email equal to another tenant's email and attach its token to that tenant.
- **Uninstall (line 114):** deletes by `external_id` and `channel = 'salla'` across ALL tenants.
- **Consumers:** the only other Salla reference is `milan-api/index.ts` (not read in this task); the token is encrypted with the same `FIELD_ENCRYPTION_KEY` scheme as `milan-api`.

### 8.3 Recommendation for Q5 (a decision for the operator, no code in this task)
1. **Approve P2** (remove the fallback; an unmatched merchant is ignored and logged with no identifier). Impact today is nil for the existing row: P2 only changes future authorize events, and the one account already exists.
2. **Confirm the existing account is intended:** it sits on the developer's own all-channel tenant, which matches a developer test store. If it is a test store, keep it; if it is unknown, the operator should identify it before anything is removed.
3. **Linking an unmatched merchant:** manual operator action (a reviewed SQL or provisioning step that names the tenant), never automatic. Do not auto-link by email until Salla's email verification is known.
4. **Add to the same security review (not part of P2):** the `.maybeSingle()` error path that falls through to the fallback, the missing replay protection, the tenant id in the log line, and the cross-tenant uninstall delete.
5. **Order:** P2 needs its own review (integration, tenant isolation) and a separate deploy go. Forbidden until new explicit approval: any P2 code, any deploy, any production write.

