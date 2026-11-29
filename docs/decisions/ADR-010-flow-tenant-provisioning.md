# ADR-010: Operator-approved Flow tenant provisioning

**Status:** PROPOSED — NOT APPROVED. This ADR remains PROPOSED until the operator explicitly approves it. The implementation PR is a DRAFT and must not be merged or deployed before that approval.

## Context
Enabling a Flow tenant needs three manual steps outside the app (`docs/audits/F-1-flow-completion.md`):
1. `automation_flow_tenant_switches`: `enabled`, `production_approved`, `test_only=false`.
2. `automation_flow_canary_accounts`: register `(tenant, platform, channel account)`.
3. Add the channel account id to the Edge secret `FLOW_DURABLE_CANARY_ACCOUNT_ID`.

The existing design deliberately keeps these out of reach of application code: the registry is writable "only by the table owner, never by an Edge Function" (migration `20261029170000`), and an operator is "never cross-tenant" (`operatorAuth.ts`).

## Decision (proposed)
Add one audited path, `flow-provisioning` (Edge Function) → three `SECURITY DEFINER` SQL functions (migration `20261130090000`), reachable only through the operator page `#/admin/flow-provisioning`.

- **Provision** is one atomic, idempotent SQL transaction: tenant active; a connected channel account of exactly that tenant and platform; switch row set (`enabled`, `production_approved`, `test_only=false`); registry row written; audit row written. Rate limit: one applied provision per minute per operator. A rejection returns a coded result and is audited; any unexpected error rolls back everything.
- **Deprovision** sets `enabled=false` only and keeps every row. It needs the exact tenant name. It is not rate limited.
- **Audit**: `automation_flow_provisioning_audit`, append-only (update/delete/truncate refused), operator id from the verified JWT only.
- **Privileges**: no table privilege is granted to `service_role`; the functions are `EXECUTE`-able by `service_role` only. The Edge Function has no table access (its dependencies expose only `rpc`).

## What this does NOT solve (explicit)
`FLOW_DURABLE_CANARY_ACCOUNT_ID` is an Edge env secret read by about 20 call sites in 7 functions. An Edge Function cannot write it, and nothing reads the allowlist from Vault. Step 3 therefore stays manual: the status page marks a tenant **partial** until the secret matches, and lists the exact ids to add or remove. Making the gates read the allowlist from the database would remove the last manual step but changes every runtime gate; it needs its own review and is out of scope here.

## Deliberate relaxations that need owner approval
1. Operators become cross-tenant for this one purpose (they name the tenant).
2. The canary registry becomes writable by an Edge Function through an audited definer function, instead of by the table owner only.

## Rejected
- Direct table grants to `service_role`: removes the audit and the validation.
- Provisioning from the browser: no server-side validation or rate limit.
- Silent change of the runtime gates to read a DB allowlist: too large a blast radius for this change.

## Rollback
`supabase/rollbacks/20261130090000_flow_provisioning.rollback.sql` drops the three functions (the audit table is kept by default). Rows already written to the switches and registry are not touched.

## Evidence
`tests/flow-provisioning-sql.test.mjs` (throwaway PostgreSQL: atomicity under injected failure, idempotency, rate limit, privileges, concurrency), `tests/flow-provisioning.test.ts` (operator auth, single-rpc atomicity, secret sync), `tests/flow-provisioning-ui.spec.ts` (confirm flows).
