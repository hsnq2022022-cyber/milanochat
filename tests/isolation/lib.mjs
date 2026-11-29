// F-3 isolation suite: shared harness. Follows the pattern of the existing SQL suites
// (tests/flow-inbound-recovery-sql.test.mjs, tests/flow-claim-begin-durable-run.test.mjs):
// a THROWAWAY local PostgreSQL cluster (temporary data dir, unix socket only,
// listen_addresses='', removed afterwards). It NEVER connects to any remote host.
//
// Schema chain = the repo's recorded installed-shape fixtures + supabase/migrations in order,
// with the PRODUCTION flow_claim_inbound body (tests/isolation/fixtures/flow_claim_inbound.sql,
// raw prosrc md5 d67fcf35e9042857c4f488d45cd9f9b9) installed over the repo migration body.
import {readFileSync,readdirSync,existsSync,mkdtempSync,rmSync,chownSync,writeFileSync,appendFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

export const HERE=dirname(fileURLToPath(import.meta.url));
export const ROOT=join(HERE,"..","..");
export const M=join(ROOT,"supabase/migrations")+"/";
export const T=join(ROOT,"tests/sql")+"/";
export const FIX=join(HERE,"fixtures")+"/";
export const md5=x=>createHash("md5").update(x).digest("hex");

export const A="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",B="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const ACC="11111111-1111-4111-8111-111111111111";   // tenant A instagram
export const ACCB="cccccccc-cccc-4ccc-8ccc-cccccccccccc";  // tenant B instagram
export const UA="99999999-9999-4999-8999-999999999999",UB="88888888-8888-4888-8888-888888888888"; // owners of tenants A / B (auth.users from the staff bootstrap)
export const SR="service_role";

// ---------------------------------------------------------------- PG binaries
export function findPgBin(){
 const c=[];
 if(process.env.PG_BIN)c.push(process.env.PG_BIN);
 try{for(const v of readdirSync("/usr/lib/postgresql").sort().reverse())c.push(`/usr/lib/postgresql/${v}/bin`);}catch{}
 return c.find(d=>["initdb","pg_ctl","postgres","psql"].every(b=>existsSync(join(d,b))))??null;
}
const isRoot=typeof process.getuid==="function"&&process.getuid()===0;
function asServer(bin,cmd,args){
 return isRoot?spawnSync("runuser",["-u","postgres","--",join(bin,cmd),...args],{encoding:"utf8"})
  :spawnSync(join(bin,cmd),args,{encoding:"utf8"});
}
const clientEnv=()=>{const e={};for(const [k,v] of Object.entries(process.env))if(!k.startsWith("PG"))e[k]=v;return e;};

// ---------------------------------------------------------------- chain
const CHAIN125_300=["20261029125000_flow_durable_button_run","20261029130000_flow_run_lifecycle",
 "20261029140000_flow_outbox_ai_retry","20261029150000_flow_takeover_resume","20261029160000_flow_credits_pause",
 "20261029170000_flow_canary_claim_durable","20261029180000_flow_durable_button_run_guards",
 "20261029190000_flow_begin_durable_run_superseding","20261029210000_flow_media_effects",
 "20261029220000_flow_media_stale_sweep","20261029230000_flow_multichannel_support",
 "20261029300000_comment_replies"].map(n=>M+n+".sql");
const LIVE_SHAPE=`
ALTER TABLE public.tenants ADD COLUMN is_active boolean NOT NULL DEFAULT true,
 ADD COLUMN business_name text NOT NULL DEFAULT 'Test Store';
ALTER TABLE public.channel_accounts ADD COLUMN is_active boolean NOT NULL DEFAULT true,
 ADD COLUMN agent_enabled boolean NOT NULL DEFAULT true,ADD COLUMN auto_reply boolean NOT NULL DEFAULT true,
 ADD COLUMN external_id text,ADD COLUMN access_token_encrypted text;
ALTER TABLE public.conversations ADD COLUMN transferred boolean NOT NULL DEFAULT false,
 ADD COLUMN auto_paused_reason text,ADD COLUMN human_agent_expires_at timestamptz;
ALTER TABLE public.messages ADD COLUMN body_encrypted text,ADD COLUMN external_message_id text,
 ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.automation_flow_tenant_switches
 ADD COLUMN production_approved boolean NOT NULL DEFAULT false;`;
// Supabase's default privileges (verified live 2026-11-29 in pg_default_acl): objects created by
// postgres in schema public are born with ALL for anon/authenticated/service_role.
const DEFAULT_ACL=`
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;`;
const AUTH=`GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;`;
// Ordered chain. Entries: {file}|{sql}. Failure of any step aborts bootstrap with the step name.
export function chain(){
 const steps=[
  {n:"live-shape bootstrap (roles, tenants, channel_accounts, conversations)",file:T+"fixtures/flow-live-shape-bootstrap.sql"},
  {n:"supabase default privileges",sql:DEFAULT_ACL+AUTH},
  {n:"installed-flow-switches fixture",file:T+"fixtures/installed-flow-switches.sql"},
  {n:"installed-flow-runtime fixture (recorded installed shape of runs/outbox/activations/publications)",file:T+"fixtures/installed-flow-runtime.sql"},
  {n:"exclusive-claim bootstrap (messages, reply_ledger, credits)",file:T+"flow-exclusive-claim-bootstrap.sql"},
  {n:"live-shape column additions",sql:LIVE_SHAPE},
  ...["20261028220000_webhook_exclusive_claim","20261028224000_delivery_attempts","20261028225000_flow_runtime_advance",
   "20261028226000_flow_outbox_delivery_attempts"].map(n=>({n:"migration "+n,file:M+n+".sql"})),
  {n:"staff-membership bootstrap",file:T+"flow-staff-membership-bootstrap.sql"},
  ...["20261028227000_tenant_staff_memberships","20261028228000_flow_internal_actions"].map(n=>({n:"migration "+n,file:M+n+".sql"})),
  ...CHAIN125_300.map(f=>({n:"migration "+f.split("/").pop(),file:f})),
  {n:"PRODUCTION flow_claim_inbound fixture (md5 d67fcf35...)",file:FIX+"flow_claim_inbound.sql"},
  ...["20261029330000_flow_claim_begin_durable_run","20261029340000_flow_inbound_routing_retry",
   "20261029350000_flow_durable_keyword_start","20261029360000_flow_inbound_recovery",
   "20261028229000_flow_meta_delivery_receipts","20261029310000_flow_ai_generations",
   "20261115150000_flow_delivery_failure_info","20261115160000_flow_registry_wake_hold",
   "20261115170000_flow_publication_rpcs"].map(n=>({n:"migration "+n,file:M+n+".sql"})),
  // consume_flow_reply is applied live but defined only under supabase/proposals/ (drift sighting, Phase 1b-prep #7)
  {n:"proposal consume_flow_reply_v2 (live function, not in migrations/)",file:join(ROOT,"supabase/proposals/consume_flow_reply_v2.sql")},
 ];
 return steps;
}
export const EXTRA_CHAIN=[]; // filled by setup when later migrations apply (see up())

// ---------------------------------------------------------------- cluster
export function up({label="iso"}={}){
 const bin=findPgBin();
 if(!bin)throw new Error("infrastructure blocked: PostgreSQL server binaries unavailable");
 if(isRoot&&spawnSync("id",["-u","postgres"]).status!==0)throw new Error("infrastructure blocked: no postgres OS user");
 const dir=mkdtempSync(join(tmpdir(),`${label}-pg-`));
 if(isRoot){
  const uid=Number(spawnSync("id",["-u","postgres"],{encoding:"utf8"}).stdout);
  const gid=Number(spawnSync("id",["-g","postgres"],{encoding:"utf8"}).stdout);
  chownSync(dir,uid,gid);
 }
 const port=20000+((process.pid*7+Date.now())%20000);
 let r=asServer(bin,"initdb",["-D",join(dir,"data"),"-U","postgres","--auth=trust","-E","UTF8","--no-locale"]);
 if(r.status!==0)throw new Error("infrastructure blocked: initdb: "+r.stderr);
 r=asServer(bin,"pg_ctl",["-D",join(dir,"data"),"-l",join(dir,"server.log"),"-w","-o",
  `-c listen_addresses='' -k ${dir} -p ${port} -c fsync=off -c autovacuum=off`,"start"]);
 if(r.status!==0)throw new Error("infrastructure blocked: pg_ctl start: "+r.stderr+r.stdout);
 const st={bin,dir,port};
 const ver=psql(st,"postgres",{sql:"SHOW server_version;"}).stdout.trim();
 st.version=ver;
 try{
  mk(st,"postgres","CREATE DATABASE base;","create base");
  for(const s of chain()){
   const r2=s.file?psql(st,"base",{file:s.file}):psql(st,"base",{sql:s.sql});
   if(r2.status!==0)throw new Error(`bootstrap step failed: ${s.n}\n${r2.stderr}`);
  }
 }catch(e){down(st);throw e;}
 return st;
}
export function down(st){
 if(!st||!st.dir)return;
 asServer(st.bin,"pg_ctl",["-D",join(st.dir,"data"),"-m","fast","-w","stop"]);
 rmSync(st.dir,{recursive:true,force:true});
}
export function psql(st,db,{sql,file,role,sub}={}){
 const a=["-X","-q","-t","-A","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose","-h",st.dir,"-p",String(st.port),"-U","postgres","-d",db];
 if(file)a.push("-f",file);
 let input;
 if(sql!==undefined){
  input=(sub?`SET "request.jwt.claim.sub"='${sub}';\n`:"")+(role?`SET ROLE ${role};\n`:"")+sql;
 }
 return spawnSync(join(st.bin,"psql"),a,{encoding:"utf8",input,env:clientEnv(),maxBuffer:1<<26});
}
function mk(st,db,sql,label){const r=psql(st,db,{sql});if(r.status!==0)throw new Error(`${label}: ${r.stderr}`);return r.stdout.trim();}
let n=0;
// Each scenario gets its own database cloned from the bootstrapped template.
export function clone(st,prefix="s",template="base"){
 const db=`${prefix}_${++n}_${process.pid%1000}`;
 mk(st,"postgres",`CREATE DATABASE ${db} TEMPLATE ${template};`,"clone");
 return db;
}
export const sqlState=err=>(String(err).match(/ERROR:\s+([0-9A-Z]{5}):/)??[])[1];
// One statement as a role inside its own transaction, always rolled back. Returns {ok,state,out,err}.
export function tx(st,db,role,stmt,{sub,commit=false}={}){
 const r=psql(st,db,{sql:`BEGIN;\n${sub?`SET LOCAL "request.jwt.claim.sub"='${sub}';\n`:""}SET LOCAL ROLE ${role};\n${stmt}\n${commit?"COMMIT":"ROLLBACK"};`});
 return {ok:r.status===0,state:sqlState(r.stderr),out:r.stdout.trim(),err:r.stderr.trim()};
}
export function rows(st,db,query,role="postgres"){
 const r=psql(st,db,{sql:`SELECT '@@'||coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb)::text FROM (${query}) x;`,role:role==="postgres"?undefined:role});
 if(r.status!==0)throw new Error(`${query}\n${r.stderr}`);
 return JSON.parse(r.stdout.split("\n").find(l=>l.startsWith("@@")).slice(2));
}
export const val=(st,db,query,role)=>{const r=rows(st,db,`SELECT (${query}) AS v`,role)[0];return r?r.v:undefined;};
export const run=(st,db,sql,label)=>{const r=psql(st,db,{sql});if(r.status!==0)throw new Error(`${label||"sql"}: ${r.stderr}`);return r.stdout.trim();};
export const L=v=>v===null||v===undefined?"NULL":`'${String(v).replace(/'/g,"''")}'`;

// ---------------------------------------------------------------- scenario seed
// Two tenants (A, B), each with an Instagram account, a published+active flow, one inbound message,
// a conversation, and (via the production RPCs) a message claim, a run and outbox effects.
export const J=o=>`'${JSON.stringify(o).replace(/'/g,"''")}'::jsonb`;
export const DOC={version:3,name:"two choices",nodes:[
 {id:"start",data:{kind:"trigger",platform:"instagram",triggerMode:"message"}},
 {id:"choose",data:{kind:"question",inputMode:"buttons",text:"choose",image:"",contentBlocks:[],options:[
  {id:"prices",label:"prices"},{id:"support",label:"support"}]}},
 {id:"yes",data:{kind:"message",text:"prices text",image:"",options:[],contentBlocks:[]}},
 {id:"no",data:{kind:"message",text:"support text",image:"",options:[],contentBlocks:[]}}],
 edges:[{source:"start",target:"choose",sourceHandle:"next"},{source:"choose",target:"yes",sourceHandle:"prices"},
  {source:"choose",target:"no",sourceHandle:"support"}]};
export const SEED=`
INSERT INTO public.channel_accounts(id,tenant_id,platform,channel) VALUES ('${ACCB}','${B}','instagram','instagram');
INSERT INTO public.automation_flow_publications(tenant_id,flow_key,revision,channel_account_id,platform,document,published_by) VALUES
 ('${A}','buttons',1,'${ACC}','instagram',${J(DOC)},'88888888-8888-4888-8888-888888888888'),
 ('${B}','bflow',1,'${ACCB}','instagram',${J(DOC)},'88888888-8888-4888-8888-888888888888');
INSERT INTO public.automation_flow_activations(tenant_id,channel_account_id,platform,flow_key,revision,is_active) VALUES
 ('${A}','${ACC}','instagram','buttons',1,true),('${B}','${ACCB}','instagram','bflow',1,true);
INSERT INTO public.automation_flow_tenant_switches(tenant_id,enabled,test_only,production_approved)
 VALUES('${A}',true,false,true),('${B}',true,false,true)
 ON CONFLICT(tenant_id) DO UPDATE SET enabled=true,test_only=false,production_approved=true;
UPDATE public.automation_flow_global_switch SET enabled=true;
INSERT INTO public.automation_flow_canary_accounts(tenant_id,channel_account_id,platform,approved_by) VALUES
 ('${A}','${ACC}','instagram','op'),('${B}','${ACCB}','instagram','op');
CREATE SCHEMA t;
GRANT USAGE ON SCHEMA t TO service_role;
CREATE TABLE t.e(name text PRIMARY KEY,tenant uuid,acc uuid,conv uuid,msg uuid,mid text);
CREATE FUNCTION t.ev(p_name text,p_tenant uuid,p_acc uuid) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE c uuid; m uuid;
BEGIN
 INSERT INTO public.conversations(id,tenant_id,account_id,wa_chat_id)
 VALUES(gen_random_uuid(),p_tenant,p_acc,'instagram:'||gen_random_uuid()) RETURNING id INTO c;
 INSERT INTO public.messages(tenant_id,conversation_id,direction,wa_message_id)
 VALUES(p_tenant,c,'in','mid.'||p_name) RETURNING id INTO m;
 INSERT INTO t.e VALUES(p_name,p_tenant,p_acc,c,m,'mid.'||p_name);
END $f$;
GRANT SELECT ON t.e TO service_role;`;
const Q_EFFECT=k=>`[{"kind":"question","idempotencyKey":"q.${k}","payload":{"kind":"question","text":"choose","inputMode":"buttons","choices":["prices","support"],"choiceIds":["prices","support"]}}]`;
export function startSql(e,o={}){
 const a={canary:true,tenant:e.tenant,acc:e.acc,platform:"instagram",mid:e.mid,conv:e.conv,msg:e.msg,
  flow:e.acc===ACCB?"bflow":"buttons",rev:1,start:"start",next:"choose",step:1,status:"awaiting_input",
  vars:"{}",wake:null,effects:Q_EFFECT(e.name),...o};
 return `SELECT acquired,run_id FROM public.flow_claim_begin_durable_run(${a.canary===null?"NULL":a.canary},${L(a.tenant)},${L(a.acc)},`+
  `${L(a.platform)},${L(a.mid)},${L(a.conv)},${L(a.msg)},${L(a.flow)},${a.rev===null?"NULL":a.rev},${L(a.start)},${L(a.next)},`+
  `${a.step===null?"NULL":a.step},${L(a.status)},${a.vars===null?"NULL":L(a.vars)+"::jsonb"},`+
  `${a.wake===null?"NULL":L(a.wake)+"::timestamptz"},${a.effects===null?"NULL":L(a.effects)+"::jsonb"})`;
}
export function event(st,db,name,tenant,acc){
 run(st,db,`SELECT t.ev('${name}','${tenant}','${acc}');`,"event "+name);
 return rows(st,db,`SELECT * FROM t.e WHERE name='${name}'`)[0];
}
// Creates a DB with seed applied. Returns {db, ea, eb, runA, runB} where ea/eb are started events (claim+run+outbox).
export function seeded(st,prefix="s"){
 const db=clone(st,prefix);
 run(st,db,SEED,"seed");
 const ea=event(st,db,"a1",A,ACC),eb=event(st,db,"b1",B,ACCB);
 const ra=rows(st,db,startSql(ea),SR),rb=rows(st,db,startSql(eb),SR);
 if(ra.length!==1||ra[0].acquired!==true)throw new Error("seed: tenant A start failed "+JSON.stringify(ra));
 if(rb.length!==1||rb[0].acquired!==true)throw new Error("seed: tenant B start failed "+JSON.stringify(rb));
 return {db,ea,eb,runA:ra[0].run_id,runB:rb[0].run_id};
}
// Whole-database data fingerprint of the Flow tables (detects any write).
export const FPSQL=`SELECT md5(string_agg(x,E'\\n' ORDER BY x)) FROM (
 SELECT 'd:'||c.oid::regclass::text||':'||md5(query_to_xml(format('SELECT t::text AS v FROM %s t ORDER BY 1',c.oid::regclass),false,false,'')::text) x
 FROM pg_class c WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace) s`;
export const fp=(st,db)=>val(st,db,`(${FPSQL.replace(/;$/,"")})`);

// ---------------------------------------------------------------- reporting
// Scenario scripts call check()/observe()/skip() and finish() sets the exit code.
export function reporter(id,title){
 const items=[];let failed=false;
 const out=process.env.ISO_RESULTS;
 const push=(status,msg,evidence)=>{
  items.push({status,msg,evidence});
  if(status==="FAIL")failed=true;
  console.log(`${status.padEnd(7)} ${id}: ${msg}${evidence?`\n        evidence: ${String(evidence).split("\n")[0].slice(0,300)}`:""}`);
 };
 return {
  // security property that MUST hold; FAIL = a finding
  expect(cond,msg,evidence){push(cond?"PASS":"FAIL",msg,evidence);},
  // characterisation of CURRENT behaviour (ADR-006/007): PASS = matches the documented behaviour
  document(cond,msg,evidence){push(cond?"PASS":"FAIL","[documents current behavior] "+msg,evidence);},
  // informational finding that is not a pass/fail property
  finding(sev,msg,evidence){push("FINDING",`[${sev}] ${msg}`,evidence);},
  skip(reason){push("SKIP",reason);},
  finish(){
   const status=failed?"FAIL":items.every(i=>i.status==="SKIP")?"SKIP":"PASS";
   console.log(`== ${id} ${title}: ${status} (${items.filter(i=>i.status==="PASS").length} pass, ${items.filter(i=>i.status==="FAIL").length} fail, ${items.filter(i=>i.status==="FINDING").length} findings, ${items.filter(i=>i.status==="SKIP").length} skip)`);
   if(out)appendFileSync(out,JSON.stringify({id,title,status,items})+"\n");
   process.exitCode=failed?1:0;
   return status;
  }
 };
}
// Standalone runner: bootstrap (or reuse ISO_STATE), run fn(st), tear down.
export async function main(id,title,fn){
 const R=reporter(id,title);
 let st,own=false;
 try{
  if(process.env.ISO_STATE&&existsSync(process.env.ISO_STATE))st=JSON.parse(readFileSync(process.env.ISO_STATE,"utf8"));
  else{st=up({label:id});own=true;}
  await fn(st,R);
 }catch(e){
  console.log(`FAIL    ${id}: harness error: ${e.message.split("\n")[0]}`);
  R.expect(false,"harness error: "+e.message.split("\n")[0],e.message.slice(0,500));
 }finally{if(own)down(st);}
 return R.finish();
}

// ---------------------------------------------------------------- catalog helpers (shared by CATALOG_* and ci_*)
export const TABLES6=["automation_flow_runs","automation_flow_outbox","automation_flow_delivery_attempts",
 "automation_flow_activations","automation_flow_publications","automation_message_claims"];
// Tables that are CLIENT-REACHABLE BY DESIGN (policy-gated; Phase 1a section 5). Anything else under
// automation_* / flow_* must have no client privilege.
export const CLIENT_ALLOWLIST=["automation_flow_drafts","automation_comment_replies"];
const FLOWFN_PRED=`(p.prosrc ~* 'automation_flow_|automation_message_claims|automation_inbound' OR p.proname ~* 'flow|automation')`;
// Client grants on automation_* / flow_* tables outside the allow-list.
export function tableViolations(st,db){
 return rows(st,db,`SELECT c.relname,r.role,p.priv
  FROM pg_class c CROSS JOIN (VALUES('anon'),('authenticated')) r(role)
  CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(priv)
  WHERE c.relnamespace='public'::regnamespace AND c.relkind IN('r','p','v','m')
   AND (c.relname LIKE 'automation\\_%' OR c.relname LIKE 'flow\\_%' OR c.relname LIKE 'system\\_alert%')
   AND c.relname<>ALL(ARRAY[${CLIENT_ALLOWLIST.map(L).join(",")}])
   AND has_table_privilege(r.role,c.oid,p.priv)
  UNION ALL SELECT c.relname,'PUBLIC','ACL' FROM pg_class c
  WHERE c.relnamespace='public'::regnamespace AND c.relkind IN('r','p','v','m')
   AND (c.relname LIKE 'automation\\_%' OR c.relname LIKE 'flow\\_%' OR c.relname LIKE 'system\\_alert%')
   AND c.relname<>ALL(ARRAY[${CLIENT_ALLOWLIST.map(L).join(",")}])
   AND EXISTS(SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee=0)
  UNION ALL SELECT table_name,grantee,privilege_type||'(column)' FROM information_schema.column_privileges
  WHERE table_schema='public' AND grantee IN('anon','authenticated','PUBLIC')
   AND (table_name LIKE 'automation\\_%' OR table_name LIKE 'flow\\_%' OR table_name LIKE 'system\\_alert%')
   AND table_name<>ALL(ARRAY[${CLIENT_ALLOWLIST.map(L).join(",")}])
  ORDER BY 1,2,3`);
}
export function flowFunctions(st,db){
 return rows(st,db,`SELECT p.proname,p.oid::regprocedure::text AS sig FROM pg_proc p
  WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' AND ${FLOWFN_PRED} ORDER BY 1`);
}
// Functions executable by anon / authenticated / PUBLIC.
export function execViolations(st,db){
 return rows(st,db,`SELECT p.proname,p.oid::regprocedure::text AS sig,
   has_function_privilege('anon',p.oid,'EXECUTE') AS anon,has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated,
   (p.proacl IS NULL OR EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0)) AS public_exec
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN('f','p') AND ${FLOWFN_PRED}
   AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE')
    OR p.proacl IS NULL OR EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0)) ORDER BY 1`);
}
