// 20261130090000_flow_provisioning: atomic, idempotent, rate-limited operator provisioning (TEST MODE only)
// plus the separate, explicit flow_approve_production step (ADR-010).
// Static checks always run; behavioural checks run against a THROWAWAY local PostgreSQL cluster
// (temporary data dir, unix socket only, removed afterwards), like the other flow SQL suites.
// Fixture tables mirror the production shape of tenants / channel_accounts / automation_flow_tenant_switches /
// automation_flow_canary_accounts; roles anon / authenticated / service_role exist with the same privileges the
// registry has in production (service_role: SELECT only). Never connects to any remote host.
import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync,mkdtempSync,rmSync,chownSync} from "node:fs";
import {spawnSync,spawn} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";

const MIG="supabase/migrations/20261130090000_flow_provisioning.sql";
const RB="supabase/rollbacks/20261130090000_flow_provisioning.rollback.sql";
const MARK="CREATED_BY_20261130090000_FLOW_PROVISIONING";
const src=f=>readFileSync(f,"utf8");
const noComments=s=>s.split("\n").map(l=>l.replace(/--.*$/,"")).join("\n");

const T1="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", T2="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", TOFF="cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const A1="11111111-1111-4111-8111-111111111111", A1B="12121212-1212-4212-8212-121212121212", A2="22222222-2222-4222-8222-222222222222";
const OP1="aaaa0000-0000-4000-8000-000000000001", OP2="aaaa0000-0000-4000-8000-000000000002";

// ---------------------------------------------------------------- static
test("DECOUPLED: provisioning source can never set the production approval; only flow_approve_production does",()=>{
 const m=noComments(src(MIG));
 const body=name=>{const i=m.indexOf("CREATE OR REPLACE FUNCTION public."+name+"(");assert.ok(i>=0,name);return m.slice(i,m.indexOf("END $f$;",i));};
 for(const fn of ["flow_provision_tenant","flow_deprovision_tenant"]){
  assert.doesNotMatch(body(fn),/production_approved\s*=\s*true/i,fn+" must not grant production approval");
  assert.doesNotMatch(body(fn),/test_only\s*=\s*false/i,fn+" must not leave test mode");
 }
 assert.match(body("flow_approve_production"),/SET production_approved=true,test_only=false/);
});

test("migration and rollback exist, are marked, and never grant table writes to service_role",()=>{
 assert.ok(existsSync(MIG));assert.ok(existsSync(RB));
 const m=noComments(src(MIG));
 assert.ok(src(MIG).includes(MARK));
 assert.doesNotMatch(m,/GRANT\s+(INSERT|UPDATE|DELETE|ALL)[^;]*TO\s+(service_role|anon|authenticated)/i);
 assert.doesNotMatch(m,/GRANT[^;]*ON\s+(TABLE\s+)?public\.automation_flow_(canary_accounts|tenant_switches)/i);
 for(const fn of ["flow_provision_tenant(uuid,uuid,uuid,text,text)","flow_deprovision_tenant(uuid,uuid,text)","flow_approve_production(uuid,uuid,text)","flow_provisioning_status()"]){
  assert.ok(m.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC,anon,authenticated`),`revoke ${fn}`);
  assert.ok(m.includes(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role`),`grant ${fn}`);
 }
 assert.equal((m.match(/SECURITY DEFINER SET search_path = pg_catalog, public/g)||[]).length,4);
 const rb=noComments(src(RB));
 assert.match(rb,/DROP FUNCTION IF EXISTS public\.flow_provision_tenant/);
 assert.match(rb,/DROP FUNCTION IF EXISTS public\.flow_approve_production/);
 assert.doesNotMatch(rb,/DROP TABLE/i,"rollback must keep the audit trail unless explicitly edited");
});

// ------------------------------------------------------------ throwaway PG
const CAND=["/usr/lib/postgresql/17/bin","/usr/lib/postgresql/16/bin","/usr/lib/postgresql/15/bin","/usr/lib/postgresql/14/bin","/usr/bin"];
const BIN=CAND.find(d=>["initdb","pg_ctl","postgres","psql"].every(b=>existsSync(join(d,b))))??null;
const isRoot=typeof process.getuid==="function"&&process.getuid()===0;
const live=!!BIN&&(!isRoot||spawnSync("id",["-u","postgres"]).status===0);
let dir="",port=0,started=false;
const asServer=(cmd,args)=>isRoot?spawnSync("runuser",["-u","postgres","--",join(BIN,cmd),...args],{encoding:"utf8"})
 :spawnSync(join(BIN,cmd),args,{encoding:"utf8"});
const pargs=(db)=>["-X","-q","-A","-t","-v","ON_ERROR_STOP=1","-h",dir,"-p",String(port),"-U","postgres","-d",db];
function psql(db,{file,sql,role}={}){
 const input=role?`SET ROLE ${role};\n${sql}`:sql;
 const a=pargs(db);if(file)a.push("-f",file);
 return spawnSync(join(BIN,"psql"),a,{encoding:"utf8",input:file?undefined:input,maxBuffer:1<<26});
}
const ok=(db,o,label="")=>{const r=psql(db,o);assert.equal(r.status,0,`${label}\n${r.stderr}`);return r.stdout.trim();};
const fails=(db,o,re)=>{const r=psql(db,o);assert.notEqual(r.status,0,"expected failure");if(re)assert.match(r.stderr,re);return r.stderr;};
const val=(db,sql,role)=>ok(db,{sql,role},sql);
const J=(db,sql,role="service_role")=>JSON.parse(val(db,sql,role));

const FIXTURE=`
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
CREATE TABLE public.tenants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,business_name text NOT NULL,
 is_active boolean NOT NULL DEFAULT false);
CREATE TABLE public.channel_accounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),platform text,is_active boolean DEFAULT true,
 status text DEFAULT 'active',UNIQUE(tenant_id,id,platform));
CREATE TABLE public.automation_flow_tenant_switches(tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,test_only boolean NOT NULL DEFAULT true,updated_at timestamptz NOT NULL DEFAULT now(),
 production_approved boolean NOT NULL DEFAULT false);
CREATE TABLE public.automation_flow_canary_accounts(
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,channel_account_id uuid NOT NULL,
 platform text NOT NULL CONSTRAINT automation_flow_canary_accounts_platform_chk CHECK(platform IN('instagram','whatsapp','facebook')),
 approved_by text NOT NULL CONSTRAINT automation_flow_canary_accounts_approved_by_chk CHECK(length(btrim(approved_by)) BETWEEN 1 AND 200),
 note text CONSTRAINT automation_flow_canary_accounts_note_chk CHECK(note IS NULL OR length(note)<=500),
 created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT automation_flow_canary_accounts_pkey PRIMARY KEY(tenant_id,platform),
 CONSTRAINT automation_flow_canary_accounts_account_uq UNIQUE(channel_account_id,platform),
 CONSTRAINT automation_flow_canary_accounts_owner_fk FOREIGN KEY(tenant_id,channel_account_id,platform)
  REFERENCES public.channel_accounts(tenant_id,id,platform) ON DELETE CASCADE);
-- production privilege shape: the registry and the switches are NOT writable by service_role
GRANT SELECT ON public.automation_flow_canary_accounts,public.automation_flow_tenant_switches,public.tenants,public.channel_accounts TO service_role;
-- Supabase default privileges: future functions are executable by everyone unless revoked
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
INSERT INTO public.tenants(id,business_name,is_active) VALUES
 ('${T1}','متجر الأول',true),('${T2}','Second Store',true),('${TOFF}','Inactive Store',false);
INSERT INTO public.channel_accounts(id,tenant_id,platform) VALUES
 ('${A1}','${T1}','instagram'),('${A1B}','${T1}','instagram'),('${A2}','${T2}','instagram');
INSERT INTO public.channel_accounts(id,tenant_id,platform,status) VALUES(gen_random_uuid(),'${T2}','whatsapp','needs_reauth');
`;
let clones=0;
before(()=>{
 if(!live)return;
 dir=mkdtempSync(join(tmpdir(),"flow-prov-pg-"));
 if(isRoot){
  const uid=Number(spawnSync("id",["-u","postgres"],{encoding:"utf8"}).stdout),gid=Number(spawnSync("id",["-g","postgres"],{encoding:"utf8"}).stdout);
  chownSync(dir,uid,gid);
 }
 port=20000+((process.pid+77)%20000);
 let r=asServer("initdb",["-D",join(dir,"data"),"-U","postgres","--auth=trust","-E","UTF8","--no-locale"]);
 assert.equal(r.status,0,r.stderr);
 r=asServer("pg_ctl",["-D",join(dir,"data"),"-l",join(dir,"server.log"),"-w","-o",`-c listen_addresses='' -k ${dir} -p ${port} -c fsync=off -c autovacuum=off`,"start"]);
 assert.equal(r.status,0,r.stderr+r.stdout);
 started=true;
 ok("postgres",{sql:"CREATE DATABASE base;"},"base");
 ok("base",{sql:FIXTURE},"fixture");
 ok("base",{file:MIG},"migration");
});
after(()=>{
 if(!dir)return;
 if(started)asServer("pg_ctl",["-D",join(dir,"data"),"-m","fast","-w","stop"]);
 rmSync(dir,{recursive:true,force:true});
});
function clone(){const db=`t_${++clones}`;ok("postgres",{sql:`CREATE DATABASE ${db} TEMPLATE base;`},"clone");return db;}
const prov=(db,op,t,a,p="instagram",note="NULL")=>J(db,`SELECT public.flow_provision_tenant('${op}','${t}','${a}','${p}',${note})`);
const deprov=(db,op,t,name)=>J(db,`SELECT public.flow_deprovision_tenant('${op}','${t}',$$${name}$$)`);
const count=(db,sql)=>Number(val(db,sql));
const sw=db=>val(db,`SELECT coalesce(json_agg(s)::text,'[]') FROM public.automation_flow_tenant_switches s`);
const skip=live?false:"no local PostgreSQL server binaries";

const flags=(db,t)=>val(db,`SELECT coalesce((SELECT enabled::text||'/'||test_only::text||'/'||production_approved::text FROM public.automation_flow_tenant_switches WHERE tenant_id='${t}'),'none')`,"postgres");
const approve=(db,op,t,name)=>J(db,`SELECT public.flow_approve_production('${op}','${t}',$$${name}$$)`);
test("provision applies switch (TEST MODE) + registry + audit in one step",{skip},()=>{
 const db=clone();
 const r=prov(db,OP1,T1,A1);
 assert.deepEqual([r.ok,r.outcome,r.tenant_id,r.channel_account_id],[true,"applied",T1,A1]);
 assert.equal(flags(db,T1),"true/true/false","enabled, test_only, NOT production_approved");
 const reg=J(db,`SELECT to_json(r) FROM public.automation_flow_canary_accounts r WHERE tenant_id='${T1}'`,"postgres");
 assert.equal(reg.channel_account_id,A1);assert.equal(reg.approved_by,`operator:${OP1}`);
 const audit=J(db,`SELECT to_json(a) FROM public.automation_flow_provisioning_audit a`,"postgres");
 assert.deepEqual([audit.operator_user_id,audit.action,audit.outcome,audit.reason,audit.tenant_id],[OP1,"provision","applied","provisioned",T1]);
});

test("idempotent: provisioning an already-active tenant is a noop (second operator), not an error",{skip},()=>{
 const db=clone();
 prov(db,OP1,T1,A1);
 const before=sw(db);
 const r=prov(db,OP2,T1,A1);
 assert.deepEqual([r.ok,r.outcome],[true,"noop"]);
 assert.equal(sw(db),before,"nothing rewritten");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),1);
 assert.equal(val(db,`SELECT outcome||':'||reason FROM public.automation_flow_provisioning_audit ORDER BY id DESC LIMIT 1`,"postgres"),"noop:already_provisioned");
});

test("rate limit: one APPLIED provision per minute per operator; other operators and expired windows are fine",{skip},()=>{
 const db=clone();
 assert.equal(prov(db,OP1,T1,A1).outcome,"applied");
 const again=prov(db,OP1,T2,A2);
 assert.deepEqual([again.ok,again.code],[false,"rate_limited"]);
 assert.ok(again.retry_after_seconds>=1&&again.retry_after_seconds<=60);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_tenant_switches WHERE tenant_id='"+T2+"'"),0,"rejected call wrote nothing");
 assert.equal(prov(db,OP2,T2,A2).outcome,"applied","another operator is not throttled");
 // an applied provision older than the window no longer throttles
 const db2=clone();
 ok(db2,{sql:`INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,created_at)
  VALUES('${OP1}','provision','applied','provisioned','${T2}',now()-interval '61 seconds')`},"old row");
 assert.equal(prov(db2,OP1,T1,A1).outcome,"applied");
 // rejected calls never start a window
 const db3=clone();
 assert.equal(prov(db3,OP1,TOFF,A1).code,"tenant_inactive");
 assert.equal(prov(db3,OP1,T1,A1).outcome,"applied");
});

test("safety: no connected channel, wrong tenant/platform, inactive/unknown tenant, registry conflict, invalid args",{skip},()=>{
 const db=clone();
 const snapshot=()=>sw(db)+val(db,"SELECT count(*) FROM public.automation_flow_canary_accounts");
 const s0=snapshot();
 // account of ANOTHER tenant, wrong platform, needs_reauth channel, unknown account
 assert.equal(prov(db,OP1,T1,A2).code,"no_connected_channel");
 assert.equal(prov(db,OP2,T1,A1,"whatsapp").code,"no_connected_channel");
 const stale=val(db,`SELECT id FROM public.channel_accounts WHERE status='needs_reauth'`,"postgres");
 assert.equal(prov(db,"aaaa0000-0000-4000-8000-000000000003",T2,stale,"whatsapp").code,"no_connected_channel");
 assert.equal(prov(db,"aaaa0000-0000-4000-8000-000000000004",T1,"99999999-9999-4999-8999-999999999999").code,"no_connected_channel");
 assert.equal(prov(db,"aaaa0000-0000-4000-8000-000000000005",TOFF,A1).code,"tenant_inactive");
 assert.equal(prov(db,"aaaa0000-0000-4000-8000-000000000006","dddddddd-dddd-4ddd-8ddd-dddddddddddd",A1).code,"tenant_not_found");
 assert.equal(snapshot(),s0,"every rejection left switches and registry untouched");
 // invalid arguments are refused before anything (not even an audit row)
 const a0=count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit");
 assert.equal(prov(db,OP1,T1,A1,"telegram").code,"invalid_arguments");
 assert.equal(J(db,`SELECT public.flow_provision_tenant(NULL,'${T1}','${A1}','instagram',NULL)`).code,"invalid_arguments");
 assert.equal(J(db,`SELECT public.flow_provision_tenant('${OP1}','${T1}','${A1}','instagram',repeat('x',501))`).code,"invalid_arguments");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit"),a0);
 // registry already holds a DIFFERENT account for this tenant+platform
 assert.equal(prov(db,OP2,T1,A1).outcome,"applied");
 assert.equal(prov(db,"aaaa0000-0000-4000-8000-000000000007",T1,A1B).code,"registry_conflict");
 assert.equal(val(db,`SELECT channel_account_id FROM public.automation_flow_canary_accounts WHERE tenant_id='${T1}'`,"postgres"),A1);
 // every rejection is audited with its reason
 const reasons=val(db,`SELECT string_agg(DISTINCT reason,',' ORDER BY reason) FROM public.automation_flow_provisioning_audit WHERE outcome='rejected'`,"postgres");
 assert.equal(reasons,"no_connected_channel,registry_conflict,tenant_inactive,tenant_not_found");
});

test("ALL-OR-NOTHING: a failure after the switch upsert rolls back switch, registry and audit",{skip},()=>{
 // (a) the registry insert fails
 let db=clone();
 ok(db,{sql:`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
  CREATE TRIGGER boom BEFORE INSERT ON public.automation_flow_canary_accounts FOR EACH ROW EXECUTE FUNCTION public.boom();`},"inject");
 fails(db,{sql:`SELECT public.flow_provision_tenant('${OP1}','${T1}','${A1}','instagram',NULL)`,role:"service_role"},/injected failure/);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_tenant_switches"),0,"switch upsert rolled back");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),0);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit"),0,"no audit row for a rolled-back call");
 // (b) the final audit insert fails AFTER both writes succeeded
 db=clone();
 ok(db,{sql:`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
   IF NEW.outcome='applied' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$;
  CREATE TRIGGER boom BEFORE INSERT ON public.automation_flow_provisioning_audit FOR EACH ROW EXECUTE FUNCTION public.boom();`},"inject");
 fails(db,{sql:`SELECT public.flow_provision_tenant('${OP1}','${T1}','${A1}','instagram',NULL)`,role:"service_role"},/audit failure/);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_tenant_switches"),0);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),0);
 // (c) an existing tenant row is NOT half-updated either
 db=clone();
 ok(db,{sql:`INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved) VALUES('${T1}',false,true,false);
  CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
  CREATE TRIGGER boom BEFORE INSERT ON public.automation_flow_canary_accounts FOR EACH ROW EXECUTE FUNCTION public.boom();`},"inject");
 fails(db,{sql:`SELECT public.flow_provision_tenant('${OP1}','${T1}','${A1}','instagram',NULL)`,role:"service_role"},/injected failure/);
 assert.equal(val(db,`SELECT enabled::text||test_only::text||production_approved::text FROM public.automation_flow_tenant_switches`),"falsetruefalse");
});

test("deprovision: disables only the switch, keeps every row, returns accounts for secret cleanup, requires the exact name",{skip},()=>{
 const db=clone();
 prov(db,OP1,T1,A1);
 const bad=deprov(db,OP2,T1,"wrong name");
 assert.deepEqual([bad.ok,bad.code],[false,"name_mismatch"]);
 assert.equal(val(db,`SELECT enabled FROM public.automation_flow_tenant_switches WHERE tenant_id='${T1}'`),"t","wrong name changed nothing");
 const r=deprov(db,OP2,T1,"  متجر الأول  ");
 assert.deepEqual([r.ok,r.outcome],[true,"applied"]);
 assert.deepEqual(r.accounts,[{channel_account_id:A1,platform:"instagram"}]);
 assert.equal(flags(db,T1),"false/true/false","only enabled changed");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),1,"registry row kept for audit");
 // idempotent
 assert.equal(deprov(db,OP2,T1,"متجر الأول").outcome,"noop");
 assert.equal(deprov(db,OP2,T2,"Second Store").outcome,"noop","never provisioned: noop, nothing created");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_tenant_switches WHERE tenant_id='"+T2+"'"),0);
 assert.equal(deprov(db,OP2,"dddddddd-dddd-4ddd-8ddd-dddddddddddd","x").code,"tenant_not_found");
 // deprovision is never rate limited, and re-provisioning later works (second operator, same registry row)
 assert.equal(prov(db,OP2,T1,A1).outcome,"applied");
 assert.equal(val(db,`SELECT enabled FROM public.automation_flow_tenant_switches WHERE tenant_id='${T1}'`),"t");
 assert.equal(val(db,`SELECT string_agg(action||':'||outcome||':'||reason,',' ORDER BY id) FROM public.automation_flow_provisioning_audit WHERE tenant_id='${T1}'`,"postgres"),
  "provision:applied:provisioned,deprovision:rejected:name_mismatch,deprovision:applied:deprovisioned,deprovision:noop:already_disabled,provision:applied:provisioned");
});

test("audit trail is append-only (update, delete, truncate refused, even for the owner)",{skip},()=>{
 const db=clone();
 prov(db,OP1,T1,A1);
 fails(db,{sql:"UPDATE public.automation_flow_provisioning_audit SET reason='x'"},/append-only/);
 fails(db,{sql:"DELETE FROM public.automation_flow_provisioning_audit"},/append-only/);
 fails(db,{sql:"TRUNCATE public.automation_flow_provisioning_audit"},/append-only/);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit"),1);
});

test("privileges: only service_role may execute; service_role still cannot write the registry or the audit directly",{skip},()=>{
 const db=clone();
 for(const role of ["anon","authenticated"]){
  for(const q of [`SELECT public.flow_provision_tenant('${OP1}','${T1}','${A1}','instagram',NULL)`,
   `SELECT public.flow_deprovision_tenant('${OP1}','${T1}','x')`,`SELECT public.flow_provisioning_status()`])
   fails(db,{sql:q,role},/permission denied/);
  fails(db,{sql:"SELECT count(*) FROM public.automation_flow_provisioning_audit",role},/permission denied/);
 }
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit"),0,"denied callers wrote nothing");
 // service_role has no table write privilege: the ONLY write path is the audited function
 fails(db,{sql:`INSERT INTO public.automation_flow_canary_accounts(tenant_id,channel_account_id,platform,approved_by) VALUES('${T1}','${A1}','instagram','x')`,role:"service_role"},/permission denied/);
 fails(db,{sql:`UPDATE public.automation_flow_tenant_switches SET enabled=true`,role:"service_role"},/permission denied/);
 fails(db,{sql:`INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id) VALUES('${OP1}','provision','applied','x','${T1}')`,role:"service_role"},/permission denied/);
 // the function itself is not callable through PUBLIC
 assert.equal(val(db,`SELECT has_function_privilege('public','public.flow_provision_tenant(uuid,uuid,uuid,text,text)','EXECUTE')`),"f");
 assert.equal(prov(db,OP1,T1,A1).outcome,"applied");
});

test("status read model: switch, registry and connected accounts per tenant",{skip},()=>{
 const db=clone();
 prov(db,OP1,T1,A1);
 const rows=J(db,"SELECT public.flow_provisioning_status()");
 assert.equal(rows.length,3);
 const t1=rows.find(r=>r.tenant_id===T1),t2=rows.find(r=>r.tenant_id===T2);
 assert.deepEqual(t1.switch,{enabled:true,production_approved:false,test_only:true});
 assert.deepEqual(t1.registry,[{channel_account_id:A1,platform:"instagram"}]);
 assert.equal(t1.connected_accounts.length,2);
 assert.equal(t2.switch,null);
 assert.deepEqual(t2.connected_accounts,[{channel_account_id:A2,platform:"instagram"}],"needs_reauth channel is not 'connected'");
 assert.equal(rows.find(r=>r.tenant_id===TOFF).is_active,false);
});

test("concurrency: two operators provisioning the same tenant serialize to one applied + one noop",{skip},async()=>{
 const db=clone();
 const run=(op,delayMs,hold)=>new Promise(res=>{
  setTimeout(()=>{
   const p=spawn(join(BIN,"psql"),pargs(db));let out="";p.stdout.on("data",d=>out+=d);p.stderr.on("data",d=>out+=d);
   p.on("close",()=>res(out));
   p.stdin.end(`SET ROLE service_role;BEGIN;SELECT public.flow_provision_tenant('${op}','${T1}','${A1}','instagram',NULL);${hold?"SELECT pg_sleep(1.2);":""}COMMIT;`);
  },delayMs);
 });
 const [a,b]=await Promise.all([run(OP1,0,true),run(OP2,300,false)]);
 const outcomes=[a,b].map(o=>JSON.parse(o.split("\n").find(l=>l.startsWith("{"))).outcome).sort();
 assert.deepEqual(outcomes,["applied","noop"]);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),1);
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit WHERE outcome='applied'"),1);
});

test("provisioning NEVER grants production: new tenant, re-provision after deprovision, and an already-live tenant",{skip},()=>{
 // new tenant -> test mode
 let db=clone();
 prov(db,OP1,T1,A1);
 assert.equal(flags(db,T1),"true/true/false");
 // a previously APPROVED but disabled tenant comes back in TEST mode (deprovision -> provision cannot resurrect production)
 db=clone();
 ok(db,{sql:`INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved) VALUES('${T1}',false,false,true);
  INSERT INTO public.automation_flow_canary_accounts(tenant_id,channel_account_id,platform,approved_by) VALUES('${T1}','${A1}','instagram','old')`},"seed");
 assert.equal(prov(db,OP1,T1,A1).outcome,"applied");
 assert.equal(flags(db,T1),"true/true/false","re-enabled in test mode; production must be approved again");
 // an already-live tenant is left exactly as it is: noop, flags untouched
 db=clone();
 ok(db,{sql:`INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved) VALUES('${T1}',true,false,true);
  INSERT INTO public.automation_flow_canary_accounts(tenant_id,channel_account_id,platform,approved_by) VALUES('${T1}','${A1}','instagram','old')`},"seed live");
 const live=prov(db,OP1,T1,A1);
 assert.deepEqual([live.ok,live.outcome],[true,"noop"]);
 assert.equal(flags(db,T1),"true/false/true","a live tenant is neither downgraded nor touched");
 // enabled + approved but registry missing (repair): the registry row is added, the flags are NOT changed
 db=clone();
 ok(db,{sql:`INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved) VALUES('${T1}',true,false,true)`},"seed repair");
 assert.equal(prov(db,OP1,T1,A1).outcome,"applied");
 assert.equal(flags(db,T1),"true/false/true");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),1);
});

test("APPROVE PRODUCTION: separate step; sets production_approved=true and test_only=false, audited, idempotent",{skip},()=>{
 const db=clone();
 prov(db,OP1,T1,A1);
 assert.equal(flags(db,T1),"true/true/false");
 const r=approve(db,OP1,T1,"  متجر الأول ");
 assert.deepEqual([r.ok,r.outcome],[true,"applied"]);
 assert.deepEqual(r.accounts,[{channel_account_id:A1,platform:"instagram"}]);
 assert.equal(flags(db,T1),"true/false/true");
 assert.equal(val(db,"SELECT count(*) FROM public.automation_flow_canary_accounts"),"1","registry untouched");
 // idempotent (another operator, so the rate window is not what answers)
 const again=approve(db,OP2,T1,"متجر الأول");
 assert.deepEqual([again.ok,again.outcome],[true,"noop"]);
 assert.equal(val(db,`SELECT string_agg(action||':'||outcome||':'||reason,',' ORDER BY id) FROM public.automation_flow_provisioning_audit`,"postgres"),
  "provision:applied:provisioned,approve_production:applied:production_approved,approve_production:noop:already_approved");
 // deprovision keeps the flags; the next provision brings it back in TEST mode, never production
 assert.equal(deprov(db,OP2,T1,"متجر الأول").outcome,"applied");
 assert.equal(flags(db,T1),"false/false/true");
});

test("approve refuses: unknown/inactive tenant, wrong name, not provisioned, disconnected channel, invalid args; every refusal changes nothing",{skip},()=>{
 const db=clone();
 const snap=()=>val(db,"SELECT coalesce(json_agg(s ORDER BY tenant_id)::text,'[]') FROM public.automation_flow_tenant_switches s","postgres");
 // not provisioned: no switch / switch disabled / switch enabled but no registry row
 assert.equal(approve(db,OP1,T2,"Second Store").code,"not_provisioned");
 ok(db,{sql:`INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved) VALUES('${T2}',false,true,false)`},"seed disabled");
 assert.equal(approve(db,OP2,T2,"Second Store").code,"not_provisioned");
 ok(db,{sql:`UPDATE public.automation_flow_tenant_switches SET enabled=true WHERE tenant_id='${T2}'`},"enable without registry");
 assert.equal(approve(db,"aaaa0000-0000-4000-8000-000000000003",T2,"Second Store").code,"not_provisioned");
 const s0=snap();
 assert.equal(approve(db,"aaaa0000-0000-4000-8000-000000000004",TOFF,"Inactive Store").code,"tenant_inactive");
 assert.equal(approve(db,"aaaa0000-0000-4000-8000-000000000005","dddddddd-dddd-4ddd-8ddd-dddddddddddd","x").code,"tenant_not_found");
 assert.equal(J(db,`SELECT public.flow_approve_production(NULL,'${T1}','x')`).code,"invalid_arguments");
 assert.equal(J(db,`SELECT public.flow_approve_production('${OP1}','${T1}',NULL)`).code,"invalid_arguments");
 assert.equal(snap(),s0,"refusals wrote no switch change");
 // wrong name on a provisioned tenant
 const db2=clone();
 prov(db2,OP1,T1,A1);
 for(const wrong of ["wrong","","متجر","  Second Store "]){
  const r=approve(db2,"aaaa0000-0000-4000-8000-000000000009",T1,wrong);
  assert.equal(r.code,"name_mismatch",JSON.stringify(wrong));
 }
 assert.equal(flags(db2,T1),"true/true/false","wrong names change nothing");
 // the registered channel is no longer connected
 ok(db2,{sql:`UPDATE public.channel_accounts SET status='needs_reauth' WHERE id='${A1}'`},"disconnect");
 assert.equal(approve(db2,"aaaa0000-0000-4000-8000-000000000010",T1,"متجر الأول").code,"no_connected_channel");
 assert.equal(flags(db2,T1),"true/true/false");
 assert.equal(val(db2,`SELECT string_agg(DISTINCT reason,',' ORDER BY reason) FROM public.automation_flow_provisioning_audit WHERE action='approve_production' AND outcome='rejected'`,"postgres"),
  "name_mismatch,no_connected_channel");
});

test("approve rate limit: one applied approval per minute per operator, separate from the provision window",{skip},()=>{
 const db=clone();
 prov(db,OP1,T1,A1);                       // provision window starts for OP1
 prov(db,OP2,T2,A2);
 assert.equal(approve(db,OP1,T1,"متجر الأول").outcome,"applied","approving right after provisioning is NOT throttled by the provision window");
 const limited=approve(db,OP1,T2,"Second Store");
 assert.deepEqual([limited.ok,limited.code],[false,"rate_limited"]);
 assert.ok(limited.retry_after_seconds>=1&&limited.retry_after_seconds<=60);
 assert.equal(flags(db,T2),"true/true/false","throttled approval changed nothing");
 assert.equal(approve(db,OP2,T2,"Second Store").outcome,"applied","another operator is not throttled");
 // expired window
 const db2=clone();
 prov(db2,OP1,T1,A1);
 ok(db2,{sql:`INSERT INTO public.automation_flow_provisioning_audit(operator_user_id,action,outcome,reason,tenant_id,created_at)
  VALUES('${OP1}','approve_production','applied','production_approved','${T2}',now()-interval '61 seconds')`},"old row");
 assert.equal(approve(db2,OP1,T1,"متجر الأول").outcome,"applied");
});

test("approve ALL-OR-NOTHING: a failure after the switch update, or in the audit insert, rolls back everything",{skip},()=>{
 let db=clone();
 prov(db,OP1,T1,A1);
 ok(db,{sql:`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failure'; END $$;
  CREATE TRIGGER boom BEFORE INSERT ON public.automation_flow_provisioning_audit FOR EACH ROW
   WHEN (NEW.action='approve_production' AND NEW.outcome='applied') EXECUTE FUNCTION public.boom();`},"inject");
 fails(db,{sql:`SELECT public.flow_approve_production('${OP2}','${T1}','متجر الأول')`,role:"service_role"},/audit failure/);
 assert.equal(flags(db,T1),"true/true/false","the switch update was rolled back with the failed audit insert");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit WHERE action='approve_production'"),0);
 db=clone();
 prov(db,OP1,T1,A1);
 ok(db,{sql:`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'update failure'; END $$;
  CREATE TRIGGER boom BEFORE UPDATE ON public.automation_flow_tenant_switches FOR EACH ROW EXECUTE FUNCTION public.boom();`},"inject");
 fails(db,{sql:`SELECT public.flow_approve_production('${OP2}','${T1}','متجر الأول')`,role:"service_role"},/update failure/);
 assert.equal(flags(db,T1),"true/true/false");
 assert.equal(count(db,"SELECT count(*) FROM public.automation_flow_provisioning_audit WHERE action='approve_production'"),0);
});

test("approve privileges: only service_role may execute it",{skip},()=>{
 const db=clone();
 for(const role of ["anon","authenticated"])
  fails(db,{sql:`SELECT public.flow_approve_production('${OP1}','${T1}','x')`,role},/permission denied/);
 assert.equal(val(db,`SELECT has_function_privilege('public','public.flow_approve_production(uuid,uuid,text)','EXECUTE')`),"f");
 assert.equal(val(db,`SELECT has_function_privilege('service_role','public.flow_approve_production(uuid,uuid,text)','EXECUTE')`),"t");
 // service_role still has no direct write on the switches: approval can only happen through the audited function
 fails(db,{sql:`UPDATE public.automation_flow_tenant_switches SET production_approved=true`,role:"service_role"},/permission denied/);
});
