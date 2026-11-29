# F-5b: Privilege exposure on `public.payments` and `public.tenants`

Date: 2026-11-29 · Model: Sonnet, no subagents · Production access: **read-only**. Catalog `SELECT`s, two aggregate counts, and two body-less `HEAD` requests through the Data API as `anon`. **No row of either table was read, nothing was written, no migration was applied.** Project `nmhefwvhoholcjrbbila`.

Required reading confirmed:
- `docs/audits/F-5-migration-sync.md` §4 finding 2: `Live anon and authenticated hold INSERT/UPDATE/DELETE/TRUNCATE (and more) table privileges on public.payments and public.tenants. RLS is on for both ... so this is not an open hole today, but RLS is the only barrier.`
- `docs/notes/work-protocol.md:14` (rule 9): `SELECT discipline. ... Never read wa_chat_id, message bodies or other PII. Prefer aggregates.` (honored: only catalogs and counts)

## 1. Verdict (short)

| Table | Exploitable today by `anon` or `authenticated`? | Risk |
|---|---|---|
| `payments` | **NO** (no reachable path found) | **P1, latent** (defense in depth); not P0 |
| `tenants` | **NO** (no reachable path found; an owner can read only their own row, by design) | **P1, latent**; not P0 |

"NO" means: every path I could construct from the catalog is closed, and the one I could test empirically (`anon` through the Data API) is closed. Residual UNKNOWNs are in section 7. RLS is the **only** barrier; the table privileges would not stop anything.

## 2. Evidence

**RLS and policies (live, `pg_policies`, `pg_class`)**

| Table | RLS on | Forced | Policies |
|---|---|---|---|
| `payments` | yes | no | **0** |
| `tenants` | yes | no | **1**: `user read own tenant`, `PERMISSIVE`, `FOR SELECT`, `TO authenticated`, `USING (user_id = auth.uid())`, no `WITH CHECK` |

Owner `postgres` for both. `anon` and `authenticated` have no `BYPASSRLS` and no `SUPERUSER`; they cannot log in (`rolcanlogin=false`); only `authenticator` can. Neither table has a trigger, a realtime publication, a view or a materialized view on top of it.

**Table grants (live)**: `anon` and `authenticated` each hold `SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` on both tables (`relacl` `arwdDxtm`), plus `postgres` and `service_role`. These come from the Supabase default privileges (`pg_default_acl`: new `public` tables get `arwdDxtm` for `anon`, `authenticated`, `service_role`; ADR-007).

**Data API (live, aggregate and header only)**: row counts `payments=10`, `tenants=10`. `HEAD /rest/v1/payments` and `/rest/v1/tenants` as `anon` returned HTTP 200 with `content-range: */0`: the Data API exposes the `public` schema (a non-existent table returns 404), and `anon` sees **0 of 10 rows** in both. `HEAD` carries no body and no data.

## 3. Functions, views, RPCs

- Functions in non-system schemas whose body mentions `payments` or `tenants`: 24. **None mentions `payments`.** All 24 mention `tenants`; **23 are not executable by `anon` or `authenticated`** (including `grant_credits(uuid,integer)`, `SECURITY DEFINER`, `anon=false auth=false`).
- The one executable by both: `public.sync_agent_prompt()`: a `RETURNS trigger` function (`SECURITY INVOKER`) that updates `tenants.agent_system_prompt`; **attached to no trigger** (`pg_trigger` count 0) and not callable as an RPC. No path.
- **Zero** `SECURITY DEFINER` functions in `public` are executable by `anon` or `authenticated`. `record_ai_usage` and `increment_widget_responses` (named in the unapplied migration headers) **do not exist live**.
- Views and materialized views over either table: none.
- Dynamic-SQL (`EXECUTE`) functions executable by the client roles: none in `public`; the only ones outside are Supabase platform internals (`realtime.*`, `storage.*`, `extensions.grant_pg_*`), not analyzed here (section 7).

## 4. Path analysis per privilege and role

`payments` (RLS on, 0 policies) and `tenants` (RLS on, one `SELECT` policy):

| Privilege | `anon` | `authenticated` |
|---|---|---|
| SELECT `payments` | privilege yes, no policy → **0 rows** (empirically confirmed: `*/0` against 10 rows) | privilege yes, no policy → **0 rows** (by Postgres RLS semantics; not tested, no user JWT) |
| INSERT/UPDATE/DELETE `payments` | privilege yes, no policy → **denied** (by semantics; write probes forbidden) | same |
| SELECT `tenants` | no policy for `anon` → **0 rows** (empirically confirmed: `*/0` against 10 rows) | **own row(s) only** (`user_id = auth.uid()`): intended; includes the owner's own `claim_token`, `credits_remaining`, prompts and `*_encrypted` ciphertext |
| INSERT/UPDATE/DELETE `tenants` | no policy → **denied** | no write policy → **denied** (so `credits_remaining` / `is_active` cannot be changed from a client) |
| **TRUNCATE**, TRIGGER, REFERENCES (both tables) | privilege yes. **RLS does not govern TRUNCATE.** Path needs the client to run a `TRUNCATE`/DDL statement: PostgREST and pg_graphql expose no such verb, `anon`/`authenticated` cannot log in, and no client-callable dynamic-SQL function exists in `public` → **no reachable path found** | same |

Only the `TRUNCATE` row is a privilege that RLS does not cover. It stays a **latent** exposure: it becomes exploitable the day any client-reachable path to arbitrary SQL appears.

## 5. Classification and minimum fix

**P1 (latent hardening), not P0.** Nothing is exploitable now, so there is no emergency. It becomes P0 if **any one** of these happens: RLS is disabled on either table; a permissive `FOR ALL`/`FOR INSERT/UPDATE/DELETE` policy is added; or a client-reachable arbitrary-SQL path appears (then `TRUNCATE` is immediate).

Which migration (evidence from reading both files against the live state; **not** dry-run, a dry run would be a write):

- **`20261029270000_payments_owner_read_only` (payments): can be applied as written.** Its preflight needs RLS on (true), no policy other than the legacy `payments_owner` or its own marked one (live has **zero** policies, so nothing trips it), and the three roles plus `auth.uid()` (present). Effect: adds an owner-only `SELECT` policy (a **behavior change**: clients can then read their own payments, today they read none), revokes `INSERT/UPDATE/DELETE/TRUNCATE` from `PUBLIC/anon/authenticated`. It leaves `anon` `SELECT/TRIGGER/REFERENCES` (still denied by RLS). Its header says all writers use the service role and `src/` has no direct payments access: **claimed there, not re-verified here**.
- **`20261029240000_tenants_billing_rls` (tenants): CANNOT be applied; it would refuse.** Its preflight rejects any policy other than the two legacy ones or its own marked three; live has `user read own tenant`, so it raises `unexpected policy ... review it before applying`. Its stated problems (`tenants_claim_link` letting any client update any tenant, `tenants_owner_all`, `wa_bindings` without RLS, anon-callable `grant_credits`) are **already closed live** (legacy policies absent, `wa_bindings` RLS on with 0 policies, `grant_credits` not executable). What remains of its value is only the privilege revocation and optionally the column-level `GRANT UPDATE (business_name, source_url)`.
- **Minimum fix for `tenants`: a new, small, live-shaped migration** (not written here): `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.tenants FROM PUBLIC, anon, authenticated`, then `GRANT SELECT` back to `authenticated` only (the existing policy keeps it own-row-only), and the same `REVOKE` for `anon` `SELECT`. The same shape would also cover `payments` if the owner-`SELECT` behavior change is not wanted.
- **When:** next maintenance window; independent of each other and of the flow chain; no deploy ordering; each is its own approved task (work-protocol rule 12). Neither is urgent.

## 6. Latent hazards found while checking (not exploitable today)

1. **`supabase/schema.sql` still defines the legacy policies** (`tenants_owner_all` line 204, `tenants_claim_link` line 207, `payments_owner` line 225). Replaying that file against production would **recreate them**: `tenants_claim_link` is `FOR UPDATE ... USING (claim_token IS NOT NULL)` for role `PUBLIC`, which per the migration header lets any client (including `anon`) update any tenant. That would be **P0 instantly**. The two rollback scripts (`supabase/rollbacks/20261029240000…`, `…270000…`) also recreate them.
2. **How the legacy policies were removed is UNKNOWN**: no row of `schema_migrations` mentions them (`tenants_claim_link`, `tenants_owner_all`, `payments_owner`, `user read own tenant`), so it happened outside recorded history.
3. **Default privileges**: every new `public` table is born with `arwdDxtm` for `anon` and `authenticated` (ADR-007, a Supabase default). RLS is the only guard on every such table, so this pattern will recur.

## 7. UNKNOWN (not resolved)

- `authenticated` behavior was derived from policies and Postgres semantics, not tested (no user JWT; write probes are forbidden).
- Supabase platform functions executable by the client roles (`realtime.apply_rls`, `realtime.send`, `storage.search`, `extensions.grant_pg_*`) were not analyzed for arbitrary-SQL paths.
- The Data API's exposed-schema setting is not readable from SQL; the 200 vs 404 behavior shows `public` is exposed.
- Whether the application's code paths (milan-api, wayl webhooks, `server/src/routes/payments.ts`) write only with the service role: stated in the migration headers, not re-verified here.
- Whether an owner should be able to read their own `claim_token`.
- Which role or tool dropped the legacy policies, and when.

## 8. Not done

No write, no migration applied or written, no policy or grant changed, no flag changed. No row of `payments` or `tenants` was read; only catalogs, two aggregate counts, and two `HEAD` requests.

## 9. Operator decisions

1. Approve a separate task to apply `20261029270000_payments_owner_read_only` (accepting the owner-`SELECT` behavior change)?
2. Approve a separate task to write the small live-shaped `tenants` revocation migration (since `20261029240000` cannot apply)?
3. Fix the replay hazard now: mark `supabase/schema.sql` as historical (or remove the three legacy `CREATE POLICY` statements) in a repo-only task?
