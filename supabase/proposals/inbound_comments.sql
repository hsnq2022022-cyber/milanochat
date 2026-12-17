-- DEPLOYMENT RECORD: Applied to project nmhefwvhoholcjrbbila on 2026-12-12
-- (supabase_migrations.schema_migrations: version 20261212185549, name inbound_comments).
-- Retained as schema record; the body below is the exact text that was applied.
-- Creates ONE new, independent table (public.inbound_comments). It changes no existing
-- table, function, policy or row, and nothing in the application reads or writes it yet.
-- Idempotent and fail-closed: an existing table is accepted only if it carries the marker below
-- AND matches the definition (columns, constraints, FKs, indexes, RLS, grants, policy); otherwise it aborts.
-- Verified on production before applying (read-only): service_role rolbypassrls=true, postgres has
-- TEMPORARY, public.inbound_comments absent, tenants/channel_accounts prerequisites (types and the
-- unique key (tenant_id,id,platform)) present. Tested on an isolated local PostgreSQL 16.15
-- (creation, re-run, 30 incompatible-table cases, 14 prerequisite/collision cases, dedupe, FK
-- tenant isolation, RLS, grants). Not tested against a copy of production (PostgreSQL 17.6).
-- Purpose: store incoming Instagram/Facebook comments independently of Flow automation.
-- updated_at is set explicitly by application code (no trigger, repo convention).
-- Never re-run CREATE TABLE on production; re-running this file is a no-op by design.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';

DO $migrate$
DECLARE
 v_marker constant text := 'CREATED_BY_20261201090000_INBOUND_COMMENTS';
 -- Single source of truth: used for the real table AND for the temporary reference table
 -- that an already existing table is compared against.
 v_body constant text := $b$
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  channel_account_id uuid NOT NULL,
  platform text NOT NULL,
  comment_id text NOT NULL,
  post_id text NOT NULL,
  parent_id text,
  from_id text NOT NULL,
  from_name text,
  comment_text_encrypted text NOT NULL,
  commented_at timestamptz,
  automation_status text NOT NULL DEFAULT 'unprocessed',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inbound_comments_pkey PRIMARY KEY (id),
  CONSTRAINT inbound_comments_comment_uq UNIQUE (tenant_id, channel_account_id, comment_id),
  CONSTRAINT inbound_comments_platform_chk CHECK (platform IN ('instagram','facebook')),
  CONSTRAINT inbound_comments_comment_id_chk CHECK (comment_id ~ '^[0-9]{1,32}(_[0-9]{1,32})?$'),
  CONSTRAINT inbound_comments_post_id_chk CHECK (post_id ~ '^[0-9]{1,32}(_[0-9]{1,32})?$'),
  CONSTRAINT inbound_comments_parent_id_chk CHECK (parent_id IS NULL OR parent_id ~ '^[0-9]{1,32}(_[0-9]{1,32})?$'),
  CONSTRAINT inbound_comments_from_id_chk CHECK (from_id ~ '^[0-9]{1,32}$'),
  CONSTRAINT inbound_comments_from_name_chk CHECK (from_name IS NULL OR length(from_name) BETWEEN 1 AND 256),
  CONSTRAINT inbound_comments_text_chk CHECK (comment_text_encrypted LIKE 'enc:v1:%' AND length(comment_text_encrypted) <= 65536),
  CONSTRAINT inbound_comments_status_chk CHECK (automation_status IN ('unprocessed','matched','no_match','ambiguous','skipped','error'))
 $b$;
 -- Foreign keys: kept apart because a TEMPORARY reference table cannot carry FKs to permanent
 -- tables; the real table gets them via format(), existing tables are checked explicitly below.
 v_fks constant text := $f$,
  CONSTRAINT inbound_comments_tenant_fk FOREIGN KEY (tenant_id)
   REFERENCES public.tenants(id) ON DELETE CASCADE,
  CONSTRAINT inbound_comments_account_fk FOREIGN KEY (tenant_id, channel_account_id, platform)
   REFERENCES public.channel_accounts(tenant_id, id, platform)$f$;
 v_tenants regclass;
 v_accounts regclass;
 v_tbl regclass;
 v_ref regclass;
 v_txt text;
 v_ok boolean;
 v_role text;
 v_diff text;
 r record;
BEGIN
 -- Serialize concurrent runs of this migration.
 PERFORM pg_advisory_xact_lock(hashtextextended('milanochat:inbound_comments_migration', 0));

 -- 1/2. Referenced tables exist and are ordinary tables.
 v_tenants := to_regclass('public.tenants');
 v_accounts := to_regclass('public.channel_accounts');
 IF v_tenants IS NULL OR v_accounts IS NULL THEN
  RAISE EXCEPTION 'inbound_comments prerequisite missing: public.tenants or public.channel_accounts';
 END IF;
 IF (SELECT relkind FROM pg_catalog.pg_class WHERE oid = v_tenants) <> 'r'
    OR (SELECT relkind FROM pg_catalog.pg_class WHERE oid = v_accounts) <> 'r' THEN
  RAISE EXCEPTION 'inbound_comments prerequisite: tenants/channel_accounts are not ordinary tables';
 END IF;

 -- 7. Roles.
 FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
   RAISE EXCEPTION 'inbound_comments prerequisite missing: role %', v_role;
  END IF;
 END LOOP;
 -- The policy below uses auth.uid().
 IF to_regprocedure('auth.uid()') IS NULL THEN
  RAISE EXCEPTION 'inbound_comments prerequisite missing: auth.uid()';
 END IF;

 -- 3/4. Referenced columns exist with the exact types.
 FOR r IN SELECT * FROM (VALUES
   ('tenants','id','uuid'),('tenants','user_id','uuid'),
   ('channel_accounts','id','uuid'),('channel_accounts','tenant_id','uuid'),
   ('channel_accounts','platform','text')) AS e(t,c,ty)
 LOOP
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod) INTO v_txt
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = ('public.' || r.t)::regclass AND a.attname = r.c
    AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_txt IS DISTINCT FROM r.ty THEN
   RAISE EXCEPTION 'inbound_comments prerequisite: %.% has type % (expected %)', r.t, r.c, coalesce(v_txt,'<missing>'), r.ty;
  END IF;
 END LOOP;

 -- 5. tenants(id): valid, immediate, non-partial, non-expression unique key on exactly (id).
 SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
  WHERE i.indrelid = v_tenants AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready
    AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnatts = 1 AND i.indnkeyatts = 1
    AND a.attname = 'id') INTO v_ok;
 IF NOT v_ok THEN
  RAISE EXCEPTION 'inbound_comments prerequisite: tenants(id) is not a valid unique key';
 END IF;

 -- 6. channel_accounts: unique key whose ORDERED columns are exactly (tenant_id, id, platform).
 SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_index i
  WHERE i.indrelid = v_accounts AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready
    AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnatts = 3 AND i.indnkeyatts = 3
    AND (SELECT array_agg(a.attname::text ORDER BY k.ord)
         FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
        = ARRAY['tenant_id','id','platform']) INTO v_ok;
 IF NOT v_ok THEN
  RAISE EXCEPTION 'inbound_comments prerequisite: channel_accounts has no valid unique key (tenant_id,id,platform)';
 END IF;

 -- 8. Existing public.inbound_comments.
 v_tbl := to_regclass('public.inbound_comments');
 IF v_tbl IS NOT NULL THEN
  -- Case 3: identity marker (exact) and plain permanent table.
  IF obj_description(v_tbl, 'pg_class') IS DISTINCT FROM v_marker THEN
   RAISE EXCEPTION 'public.inbound_comments exists without the expected marker %; refusing to adopt it', v_marker;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = v_tbl AND c.relkind = 'r'
                 AND c.relpersistence = 'p' AND NOT c.relispartition AND NOT c.relhassubclass)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid = v_tbl) THEN
   RAISE EXCEPTION 'public.inbound_comments has the marker but is not a plain permanent table';
  END IF;

  -- Case 4: compare against a temporary reference built from the SAME definition text.
  EXECUTE format('CREATE TEMPORARY TABLE pg_temp.inbound_comments_ref(%s) ON COMMIT DROP', v_body);
  v_ref := to_regclass('pg_temp.inbound_comments_ref');
  EXECUTE 'CREATE INDEX inbound_comments_inbox_idx ON pg_temp.inbound_comments_ref (tenant_id, created_at DESC, id DESC)';
  EXECUTE 'CREATE INDEX inbound_comments_account_idx ON pg_temp.inbound_comments_ref (tenant_id, channel_account_id, created_at DESC, id DESC)';
  EXECUTE 'ALTER TABLE pg_temp.inbound_comments_ref ENABLE ROW LEVEL SECURITY';
  EXECUTE $p$CREATE POLICY inbound_comments_owner_select ON pg_temp.inbound_comments_ref
    FOR SELECT TO authenticated
    USING (tenant_id IN (SELECT t.id FROM public.tenants t WHERE t.user_id = (SELECT auth.uid())))$p$;

  -- columns: name, type, nullability, default, generated/identity
  WITH c AS (
   SELECT a.attrelid, a.attname::text n, pg_catalog.format_type(a.atttypid, a.atttypmod) t,
          a.attnotnull nn, pg_catalog.pg_get_expr(d.adbin, d.adrelid) df,
          a.attgenerated::text g, a.attidentity::text idn
   FROM pg_catalog.pg_attribute a
   LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid IN (v_tbl, v_ref) AND a.attnum > 0 AND NOT a.attisdropped)
  SELECT string_agg(x.s, '; ') INTO v_diff FROM (
   SELECT 'column differs/extra in actual: ' || n || ' ' || t || ' notnull=' || nn || ' default=' || coalesce(df,'-') || ' gen=' || g || ' identity=' || idn AS s
    FROM (SELECT n,t,nn,df,g,idn FROM c WHERE attrelid = v_tbl EXCEPT SELECT n,t,nn,df,g,idn FROM c WHERE attrelid = v_ref) a1
   UNION ALL
   SELECT 'column missing/expected: ' || n || ' ' || t || ' notnull=' || nn || ' default=' || coalesce(df,'-')
    FROM (SELECT n,t,nn,df,g,idn FROM c WHERE attrelid = v_ref EXCEPT SELECT n,t,nn,df,g,idn FROM c WHERE attrelid = v_tbl) a2
  ) x;
  IF v_diff IS NOT NULL THEN RAISE EXCEPTION 'public.inbound_comments incompatible: %', v_diff; END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = v_tbl AND a.attnum > 0
             AND NOT a.attisdropped AND a.attacl IS NOT NULL) THEN
   RAISE EXCEPTION 'public.inbound_comments incompatible: column-level privileges present';
  END IF;

  -- constraints (PK, UNIQUE, FK incl. referenced columns/order/actions, CHECK) by name + definition
  WITH k AS (
   SELECT con.conrelid, con.conname::text n, con.contype::text ty,
          pg_catalog.pg_get_constraintdef(con.oid) df, con.convalidated v, con.condeferrable dfr, con.condeferred dfd
   FROM pg_catalog.pg_constraint con WHERE con.conrelid IN (v_tbl, v_ref) AND con.contype <> 'f')
  SELECT string_agg(x.s, '; ') INTO v_diff FROM (
   SELECT 'constraint differs/extra in actual: ' || n || ' ' || df AS s
    FROM (SELECT n,ty,df,v,dfr,dfd FROM k WHERE conrelid = v_tbl EXCEPT SELECT n,ty,df,v,dfr,dfd FROM k WHERE conrelid = v_ref) a1
   UNION ALL
   SELECT 'constraint missing/expected: ' || n
    FROM (SELECT n,ty,df,v,dfr,dfd FROM k WHERE conrelid = v_ref EXCEPT SELECT n,ty,df,v,dfr,dfd FROM k WHERE conrelid = v_tbl) a2
  ) x;
  IF v_diff IS NOT NULL THEN RAISE EXCEPTION 'public.inbound_comments incompatible: %', v_diff; END IF;


  -- foreign keys: name, referenced table, ORDERED local/referenced columns, actions, validity
  WITH f AS (
   SELECT con.conname::text n, con.confrelid::regclass::text rt,
          (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
           FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
           JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) lc,
          (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
           FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
           JOIN pg_catalog.pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) rc,
          con.confupdtype::text up, con.confdeltype::text dl, con.confmatchtype::text mt,
          con.convalidated v, con.condeferrable dfr, con.condeferred dfd
   FROM pg_catalog.pg_constraint con WHERE con.conrelid = v_tbl AND con.contype = 'f')
  SELECT string_agg(y.s, '; ') INTO v_diff FROM (
   SELECT 'foreign key differs/extra in actual: ' || n AS s
    FROM (SELECT * FROM f EXCEPT SELECT * FROM (VALUES
      ('inbound_comments_tenant_fk','tenants','tenant_id','id','a','c','s',true,false,false),
      ('inbound_comments_account_fk','channel_accounts','tenant_id,channel_account_id,platform','tenant_id,id,platform','a','a','s',true,false,false)
     ) e(n,rt,lc,rc,up,dl,mt,v,dfr,dfd)) a1
   UNION ALL
   SELECT 'foreign key missing/expected: ' || n
    FROM (SELECT * FROM (VALUES
      ('inbound_comments_tenant_fk','tenants','tenant_id','id','a','c','s',true,false,false),
      ('inbound_comments_account_fk','channel_accounts','tenant_id,channel_account_id,platform','tenant_id,id,platform','a','a','s',true,false,false)
     ) e(n,rt,lc,rc,up,dl,mt,v,dfr,dfd) EXCEPT SELECT * FROM f) a2
  ) y;
  IF v_diff IS NOT NULL THEN RAISE EXCEPTION 'public.inbound_comments incompatible: %', v_diff; END IF;

  -- indexes: name, validity, definition (table identity normalised)
  WITH ix AS (
   SELECT i.indrelid, ic.relname::text n, i.indisunique u, i.indisvalid v, i.indisready rd, (i.indpred IS NOT NULL) part,
          regexp_replace(pg_catalog.pg_get_indexdef(i.indexrelid), ' ON \S+ ', ' ON T ') df
   FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
   WHERE i.indrelid IN (v_tbl, v_ref))
  SELECT string_agg(x.s, '; ') INTO v_diff FROM (
   SELECT 'index differs/extra in actual: ' || n AS s
    FROM (SELECT n,u,v,rd,part,df FROM ix WHERE indrelid = v_tbl EXCEPT SELECT n,u,v,rd,part,df FROM ix WHERE indrelid = v_ref) a1
   UNION ALL
   SELECT 'index missing/expected: ' || n
    FROM (SELECT n,u,v,rd,part,df FROM ix WHERE indrelid = v_ref EXCEPT SELECT n,u,v,rd,part,df FROM ix WHERE indrelid = v_tbl) a2
  ) x;
  IF v_diff IS NOT NULL THEN RAISE EXCEPTION 'public.inbound_comments incompatible: %', v_diff; END IF;

  -- no user triggers / rules
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = v_tbl AND NOT t.tgisinternal)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite w WHERE w.ev_class = v_tbl) THEN
   RAISE EXCEPTION 'public.inbound_comments incompatible: unexpected trigger or rule';
  END IF;

  -- RLS enabled
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = v_tbl) THEN
   RAISE EXCEPTION 'public.inbound_comments incompatible: RLS is not enabled';
  END IF;

  -- table grants (owner excluded): exactly service_role SELECT/INSERT/UPDATE, authenticated SELECT
  WITH g AS (
   SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(x.grantee) END AS who,
          x.privilege_type::text p, x.is_grantable gr
   FROM pg_catalog.pg_class c, LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) x
   WHERE c.oid = v_tbl AND x.grantee <> c.relowner)
  SELECT string_agg(y.s, '; ') INTO v_diff FROM (
   SELECT 'grant unexpected: ' || who || ' ' || p AS s
    FROM (SELECT who,p,gr FROM g EXCEPT SELECT * FROM (VALUES ('service_role','SELECT',false),('service_role','INSERT',false),('service_role','UPDATE',false),('authenticated','SELECT',false)) e(who,p,gr)) a1
   UNION ALL
   SELECT 'grant missing: ' || who || ' ' || p
    FROM (SELECT * FROM (VALUES ('service_role','SELECT',false),('service_role','INSERT',false),('service_role','UPDATE',false),('authenticated','SELECT',false)) e(who,p,gr) EXCEPT SELECT who,p,gr FROM g) a2
  ) y;
  IF v_diff IS NOT NULL THEN RAISE EXCEPTION 'public.inbound_comments incompatible: %', v_diff; END IF;

  -- policies: name, command, permissive, roles, USING / WITH CHECK text
  WITH pol AS (
   SELECT p.polrelid, p.polname::text n, p.polcmd::text cmd, p.polpermissive pm,
          (SELECT string_agg(CASE WHEN ro = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(ro) END, ',' ORDER BY ro)
           FROM unnest(p.polroles) ro) roles,
          coalesce(pg_catalog.pg_get_expr(p.polqual, p.polrelid),'-') q,
          coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid),'-') wc
   FROM pg_catalog.pg_policy p WHERE p.polrelid IN (v_tbl, v_ref))
  SELECT string_agg(x.s, '; ') INTO v_diff FROM (
   SELECT 'policy differs/extra in actual: ' || n AS s
    FROM (SELECT n,cmd,pm,roles,q,wc FROM pol WHERE polrelid = v_tbl EXCEPT SELECT n,cmd,pm,roles,q,wc FROM pol WHERE polrelid = v_ref) a1
   UNION ALL
   SELECT 'policy missing/expected: ' || n
    FROM (SELECT n,cmd,pm,roles,q,wc FROM pol WHERE polrelid = v_ref EXCEPT SELECT n,cmd,pm,roles,q,wc FROM pol WHERE polrelid = v_tbl) a2
  ) x;
  IF v_diff IS NOT NULL THEN RAISE EXCEPTION 'public.inbound_comments incompatible: %', v_diff; END IF;

  -- Case 2: fully compatible. Nothing is created, altered, granted or dropped.
  RAISE NOTICE 'public.inbound_comments already present, marked and fully compatible; no change made';
  RETURN;
 END IF;

 -- Case 1: create. Plain CREATE (never IF NOT EXISTS): any name collision aborts the migration.
 EXECUTE format('CREATE TABLE public.inbound_comments(%s%s)', v_body, v_fks);
 EXECUTE format('COMMENT ON TABLE public.inbound_comments IS %L', v_marker);
 CREATE INDEX inbound_comments_inbox_idx
  ON public.inbound_comments (tenant_id, created_at DESC, id DESC);
 CREATE INDEX inbound_comments_account_idx
  ON public.inbound_comments (tenant_id, channel_account_id, created_at DESC, id DESC);
 ALTER TABLE public.inbound_comments ENABLE ROW LEVEL SECURITY;
 REVOKE ALL ON public.inbound_comments FROM PUBLIC, anon, authenticated, service_role;
 GRANT SELECT, INSERT, UPDATE ON public.inbound_comments TO service_role;
 GRANT SELECT ON public.inbound_comments TO authenticated;
 CREATE POLICY inbound_comments_owner_select ON public.inbound_comments
  FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT t.id FROM public.tenants t WHERE t.user_id = (SELECT auth.uid())));
END
$migrate$;
COMMIT;
