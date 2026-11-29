# ADR-010: Operator-approved Flow tenant provisioning, with production approval as a separate step

**Status:** ACCEPTED (2026-11-29) — operator decision. The implementation PR (#240) stays a DRAFT: merging, applying the migration and deploying the function each need their own explicit go.

## Context
Enabling a Flow tenant needs three manual steps outside the app (`docs/audits/F-1-flow-completion.md`):
1. `automation_flow_tenant_switches`: `enabled`, `production_approved`, `test_only=false`.
2. `automation_flow_canary_accounts`: register `(tenant, platform, channel account)`.
3. Add the channel account id to the Edge secret `FLOW_DURABLE_CANARY_ACCOUNT_ID`.

The existing design deliberately kept these out of reach of application code: the registry is writable "only by the table owner, never by an Edge Function" (migration `20261029170000`), and an operator is "never cross-tenant" (`operatorAuth.ts`).

## Operator decisions (2026-11-29)
1. **Cross-tenant operator: APPROVED.** An operator names the tenant to provision.
2. **Registry writable through an audited function: APPROVED.** No table privilege is granted to `service_role`; the writes happen only inside the audited SQL functions below.
3. **`production_approved` through provisioning: REJECTED.** Provisioning can only ever leave a tenant in TEST MODE. Production approval is a separate, explicit action.
4. **The secret step stays manual; the "partial" state is accepted.**

## Decision
One audited path: Edge Function `flow-provisioning` → four `SECURITY DEFINER` SQL functions (migration `20261130090000`) → operator page `#/admin/flow-provisioning`. Every call is audited in `automation_flow_provisioning_audit` (append-only: update, delete and truncate are refused) with the operator id from the verified JWT only.

| Step | Action | What it writes | Guard |
|---|---|---|---|
| 1 | `provision_tenant` | switch `enabled=true, test_only=true, production_approved=false`; registry row | tenant active; a connected channel account of exactly that tenant and platform; rate limit 1 applied provision per minute per operator |
| 2 | `approve_production` | `production_approved=true, test_only=false` | tenant already provisioned (switch enabled + registry row); every registered account still connected; **exact tenant name typed**; own rate limit of 1 applied approval per minute per operator |
| — | `deprovision_tenant` | `enabled=false` only; every row kept | exact tenant name typed; never rate limited |

Rules that keep the two steps decoupled:
- `provision_tenant` never writes `production_approved=true` or `test_only=false` (asserted by the SQL tests, including a source check). The UI request carries no approval field at all.
- A tenant that is already enabled is left exactly as it is (noop): a live tenant is never downgraded or upgraded by a repeat provision.
- A missing or disabled switch starts again in test mode, so `deprovision` followed by `provision` cannot silently bring production back; it needs a new `approve_production`.
- Idempotent: a repeated provision or approval is a coded noop. Every rejection is a coded result and is audited. An unexpected error rolls back everything, including the audit row.

## What this does NOT solve (accepted)
`FLOW_DURABLE_CANARY_ACCOUNT_ID` is an Edge env secret read by about 20 call sites in 7 functions. An Edge Function cannot write it, and nothing reads the allowlist from Vault. The status page therefore marks a tenant **partial** until the secret matches the registry and lists the exact ids to add or remove. Until then the gates fail closed (the account is simply not served). Making the gates read a database allowlist would remove the last manual step but changes every runtime gate; it needs its own decision.

## Rejected
- Direct table grants to `service_role`: removes the audit and the validation.
- Provisioning from the browser: no server-side validation or rate limit.
- Granting production approval as part of provisioning (operator decision 3).
- Silent change of the runtime gates to read a DB allowlist: too large a blast radius for this change.

## Rollback
`supabase/rollbacks/20261130090000_flow_provisioning.rollback.sql` drops the four functions (the audit table is kept by default). Rows already written to the switches and registry are not touched.

## Evidence
`tests/flow-provisioning-sql.test.mjs` (throwaway PostgreSQL: atomicity under injected failure, idempotency, rate limits, privileges, concurrency, decoupling), `tests/flow-provisioning.test.ts` (operator auth, single-rpc atomicity, secret sync, approve action), `tests/flow-provisioning-ui.spec.ts` (confirm and typed-name flows for provision, approve and deprovision).
