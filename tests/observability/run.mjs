// P0-1 + P0-2 observability tests (ADR-008/009) on the ephemeral local PG16 of tests/isolation/lib.mjs.
//   node tests/observability/run.mjs        -> per-test PASS/FAIL, exit 0/1
// Base = the isolation chain (production-equivalent Flow schema) + pg_net response-log stub + the NEW migration
// supabase/migrations/20261129100000_flow_observability_alerts.sql. Never connects to any remote host.
import {up,down,psql,run,rows,val,tx,clone,seeded,fp,SR,A,B,UA,ROOT,reporter,tableViolations,execViolations} from "../isolation/lib.mjs";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
const here=dirname(fileURLToPath(import.meta.url));
const MIG=join(ROOT,"supabase/migrations/20261129100000_flow_observability_alerts.sql");
const R=reporter("OBS","P0-1 + P0-2 worker observability");
const T=(n,title,fn)=>{ // each test: its own cloned database
 try{fn(n,title);}catch(e){R.expect(false,`${n} ${title}: harness error: ${e.message.split("\n")[0]}`,e.message.slice(0,300));}
};
let st;
try{
 st=up({label:"obs"});
 for(const [n,f] of [["pg_net response-log stub",{file:join(here,"fixtures/net_stub.sql")}],["migration 20261129100000",{file:MIG}]]){
  const r=psql(st,"base",f);
  if(r.status!==0)throw new Error(`infrastructure blocked: ${n}: ${r.stderr}`);
 }
 const mk=prefix=>clone(st,prefix);
 const check=(db,args="")=>val(st,db,`public.flow_observability_check(${args})`,SR);
 const alerts=(db,where="true")=>rows(st,db,`SELECT id,dedup_key,kind,severity,status,checks_seen,resolved_by,details FROM public.system_alerts WHERE ${where} ORDER BY id`);
 // n responses, the newest `ageSec`+1 seconds before `base` (default now()), one second apart going back in time
 const resp=(db,n,status,{ageSec=30,content='{"message":"unauthorized"}',timed=false,base="now()"}={})=>run(st,db,
  `INSERT INTO net._http_response(status_code,content,timed_out,created) SELECT ${status===null?"NULL":status},'${content}',${timed},${base}-make_interval(secs=>${ageSec}+g) FROM generate_series(1,${n}) g;`,"responses");
 const stick=(db,runId,minutesOverdue)=>run(st,db,`UPDATE public.automation_flow_runs SET run_status='sleeping',wake_at=now()-interval '${minutesOverdue} minutes' WHERE id='${runId}';`,"sleeping");

 // O1: P0-1 detection: 5 consecutive 401 -> one alert
 T("O1","P0-1: 5 x HTTP 401 in the window -> exactly one critical alert",()=>{
  const db=mk("o1");resp(db,5,401);
  const r=check(db);const a=alerts(db);
  R.expect(a.length===1&&a[0].kind==="worker_http_failure"&&a[0].severity==="critical"&&a[0].status==="open",
   "O1 5 x 401 -> 1 open critical worker_http_failure alert",JSON.stringify(a.map(x=>[x.kind,x.severity,x.status]))+" "+JSON.stringify(r.http));
  R.expect(a[0].details.status_counts["401"]===5&&/unauthorized/.test(a[0].details.sample_content),"O1 alert carries status counts and the worker's own answer",JSON.stringify(a[0].details.status_counts)+" "+a[0].details.sample_content);
 });
 // O2: dedup
 T("O2","P0-1 dedup: 100+ failures, repeated checks -> still one row",()=>{
  const db=mk("o2");resp(db,100,401);
  check(db);check(db);check(db);resp(db,50,502);check(db);
  const a=alerts(db);
  R.expect(a.length===1,"O2 100 x 401 then 50 x 502, 4 checks -> exactly 1 alert row",`rows=${a.length}`);
  R.expect(a[0].checks_seen===4&&a[0].details.failed===150,"O2 the single row accumulates evidence (checks_seen=4, failed=150) instead of new rows",`checks_seen=${a[0].checks_seen} failed=${a[0].details.failed}`);
 });
 // O3: no false positives
 T("O3","P0-1 thresholds: blips, 423 and 200s do not alert",()=>{
  const db=mk("o3");
  resp(db,4,502);resp(db,200,200,{content:'{"message":"ok"}'});resp(db,500,423,{content:'{"message":"worker rollout not approved"}'});
  check(db);
  R.expect(alerts(db).length===0,"O3 4 x 502 + 200 x 200 + 500 x 423 -> no alert (below threshold; 423 = documented closed gate)","alerts=0");
  resp(db,1,403);check(db);
  R.expect(alerts(db).length===1&&alerts(db)[0].severity==="warning","O3 adding 1 x 403 makes 5 failures (only 1 auth-class) -> warning alert (failure threshold 5, not critical)",JSON.stringify(alerts(db).map(a=>[a.severity,a.details.failed])));
 });
 // O4: auth-class threshold and timeouts
 T("O4","P0-1: 3 x 401 (auth class) alerts; timeouts count as failures",()=>{
  const db=mk("o4");resp(db,2,401);check(db);
  R.expect(alerts(db).length===0,"O4 2 x 401 -> no alert yet","");
  resp(db,1,401);check(db);
  R.expect(alerts(db).length===1&&alerts(db)[0].severity==="critical","O4 3 x 401 -> critical alert (auth threshold 3)",JSON.stringify(alerts(db).map(a=>a.severity)));
  const db2=mk("o4b");resp(db2,5,null,{timed:true,content:""});check(db2);
  R.expect(alerts(db2).length===1&&alerts(db2)[0].details.status_counts.timeout===5,"O4 5 timed-out requests -> alert with status_counts.timeout=5",JSON.stringify(alerts(db2)[0]?.details.status_counts));
 });
 // O5: P0-1 recovery hysteresis
 T("O5","P0-1 recovery: alert closes only after the window has been quiet for 15 minutes",()=>{
  const db=mk("o5");resp(db,6,401);check(db);
  R.expect(alerts(db).length===1,"O5 opened","");
  // 12 minutes later, no new failures: failures aged out of the 10 min window but < 15 min since last seen
  const r1=check(db,`now()+interval '12 minutes'`);
  R.expect(alerts(db)[0].status==="open","O5 12 min after the last failure the alert is still open (hysteresis 15 min)",alerts(db)[0].status);
  check(db,`now()+interval '30 minutes'`);
  const a=alerts(db)[0];
  R.expect(a.status==="resolved"&&a.resolved_by==="auto","O5 30 min later with no failures -> resolved automatically",`${a.status}/${a.resolved_by}`);
  resp(db,6,401,{base:"now()+interval '31 minutes'"});check(db,`now()+interval '31 minutes'`);
  R.expect(alerts(db).length===2,"O5 a new failure burst after resolution opens a NEW alert row (history kept)",`rows=${alerts(db).length}`);
 });
 // O6: P0-2 detection + severity escalation
 T("O6","P0-2: sleeping run past wake_at -> alert; escalates to critical at 60 min",()=>{
  const s=seeded(st,"o6");stick(s.db,s.runA,30);
  check(s.db);let a=alerts(s.db);
  R.expect(a.length===1&&a[0].kind==="stuck_sleeping_run"&&a[0].severity==="warning","O6 run 30 min overdue -> 1 warning alert",JSON.stringify(a.map(x=>[x.kind,x.severity])));
  R.expect(a[0].details.stuck_runs===1&&a[0].details.sample_run_ids[0]===s.runA&&a[0].details.oldest_overdue_seconds>=1790,"O6 alert carries run id, count and age",JSON.stringify(a[0].details).slice(0,200));
  R.expect(!JSON.stringify(a[0].details).includes(A),"O6 raw tenant id is not stored in the alert (only a short hash)","no tenant uuid in details");
  stick(s.db,s.runA,90);check(s.db);a=alerts(s.db);
  R.expect(a.length===1&&a[0].severity==="critical"&&a[0].checks_seen===2,"O6 same row escalates to critical at 90 min (no second row)",JSON.stringify(a.map(x=>[x.severity,x.checks_seen])));
 });
 // O7: P0-2 exclusions (no false positives)
 T("O7","P0-2: intentional holds and fresh runs do not alert",()=>{
  const s=seeded(st,"o7");
  stick(s.db,s.runA,5);check(s.db);
  R.expect(alerts(s.db).length===0,"O7 5 min overdue (< 10 min warn) -> no alert","");
  stick(s.db,s.runA,30);
  run(st,s.db,`INSERT INTO public.automation_flow_run_leases(tenant_id,run_id,expires_at) VALUES('${A}','${s.runA}',now()+interval '2 minutes');`,"lease");
  check(s.db);R.expect(alerts(s.db).length===0,"O7 live lease (worker is serving it) -> no alert","");
  run(st,s.db,`DELETE FROM public.automation_flow_run_leases;UPDATE public.automation_flow_global_switch SET enabled=false;`,"gate off");
  check(s.db);R.expect(alerts(s.db).length===0,"O7 global kill switch OFF (intentional) -> no alert","");
  run(st,s.db,`UPDATE public.automation_flow_global_switch SET enabled=true;UPDATE public.automation_flow_tenant_switches SET enabled=false WHERE tenant_id='${A}';`,"tenant off");
  check(s.db);R.expect(alerts(s.db).length===0,"O7 tenant switch OFF (intentional) -> no alert","");
  run(st,s.db,`UPDATE public.automation_flow_tenant_switches SET enabled=true WHERE tenant_id='${A}';UPDATE public.tenants SET is_active=false WHERE id='${A}';`,"tenant paused");
  check(s.db);R.expect(alerts(s.db).length===0,"O7 tenant inactive (paused channel) -> no alert (flow_end_stale_paused_runs owns it)","");
  run(st,s.db,`UPDATE public.tenants SET is_active=true WHERE id='${A}';`,"restore");
  check(s.db);R.expect(alerts(s.db).length===1,"O7 control: everything eligible again -> alert fires",`alerts=${alerts(s.db).length}`);
 });
 // O8: P0-2 recovery
 T("O8","P0-2 recovery: worker serves the run -> alert resolved; no re-alert",()=>{
  const s=seeded(st,"o8");stick(s.db,s.runA,30);check(s.db);
  R.expect(alerts(s.db).length===1,"O8 alert open while the run is stuck","");
  const leased=rows(st,s.db,`SELECT run_id FROM public.flow_lease_due_runs(20)`,SR);
  R.expect(leased.some(l=>l.run_id===s.runA),"O8 the real worker RPC flow_lease_due_runs leases the run (the worker 'wakes' it)",JSON.stringify(leased).slice(0,120));
  const r=check(s.db);const a=alerts(s.db);
  R.expect(a[0].status==="resolved"&&a[0].resolved_by==="auto"&&r.alerts_resolved===1,"O8 next check marks the alert resolved (auto)",`${a[0].status}/${a[0].resolved_by}`);
  check(s.db);check(s.db);
  R.expect(alerts(s.db).length===1,"O8 further checks create no new alert","rows=1");
  stick(s.db,s.runB,20);run(st,s.db,`UPDATE public.automation_flow_run_leases SET expires_at=now()-interval '1 minute';`,"expire");check(s.db);
  R.expect(alerts(s.db).length===2&&alerts(s.db)[1].status==="open","O8 a LATER, different stuck run opens a new alert row",JSON.stringify(alerts(s.db).map(x=>x.status)));
 });
 // O9: idempotency
 T("O9","Idempotency: two checks in the same window -> one alert",()=>{
  const s=seeded(st,"o9");stick(s.db,s.runA,30);resp(s.db,6,401);
  const r1=check(s.db),r2=check(s.db);
  R.expect(alerts(s.db).length===2&&alerts(s.db).map(a=>a.kind).sort().join()==="stuck_sleeping_run,worker_http_failure","O9 both detectors fire once each after two checks",JSON.stringify(alerts(s.db).map(a=>a.kind)));
  R.expect(r1.alerts_opened===2&&r2.alerts_opened===0&&r2.alerts_updated===2,"O9 first check opens 2, second opens 0 and updates 2",JSON.stringify([r1.alerts_opened,r2.alerts_opened,r2.alerts_updated]));
 });
 // O10: acknowledge + retention + heartbeat
 T("O10","Acknowledge, retention and heartbeat",()=>{
  const db=mk("o10");resp(db,6,401);check(db);
  const id=alerts(db)[0].id;
  R.expect(val(st,db,`public.system_alert_ack(${id},'operator','seen, investigating')`,SR)===true,"O10 acknowledge returns true","");
  check(db);
  const a=alerts(db);
  R.expect(a.length===1&&a[0].status==="acknowledged","O10 acknowledged alert stays one row and keeps deduplicating while the failure persists",JSON.stringify(a.map(x=>[x.status,x.checks_seen])));
  run(st,db,`INSERT INTO public.system_alerts(dedup_key,kind,severity,status,title,first_seen_at,last_seen_at,resolved_at,resolved_by)
   VALUES('old1','worker_http_failure','warning','resolved','old',now()-interval '120 days',now()-interval '120 days',now()-interval '100 days','auto'),
         ('new1','worker_http_failure','warning','resolved','new',now()-interval '20 days',now()-interval '20 days',now()-interval '10 days','auto');`,"old alerts");
  const n=val(st,db,`public.system_alerts_prune(interval '90 days')`,SR);
  R.expect(n===1&&alerts(db,"dedup_key IN('old1','new1')").map(x=>x.dedup_key).join()==="new1","ADR-009: resolved alerts older than 90 days pruned (1), newer kept",`pruned=${n}`);
  R.expect(alerts(db,"status IN('open','acknowledged')").length===1,"ADR-009: open/acknowledged alerts are never pruned","");
  const hb=rows(st,db,`SELECT * FROM public.system_alerts_status`,SR)[0];
  R.expect(hb.open_alerts===0&&hb.acknowledged_alerts===1&&hb.last_check_age_s!==null&&hb.http_source_present===true,"O10 operator view: counts and last_check age present (heartbeat)",JSON.stringify(hb));
 });
 // O11: replay of the 11-09 incident
 T("O11","Replay of the 11-09 incident shape: detection latency",()=>{
  const s=seeded(st,"o11");
  // t0 = first 401. one 401 per minute for 90 minutes (the real incident: ~1/min for 5.8 days). run wake_at = t0+1 min.
  run(st,s.db,`INSERT INTO net._http_response(status_code,content,created)
   SELECT 401,'{"message":"unauthorized"}',now()-interval '90 minutes'+make_interval(mins=>g) FROM generate_series(0,89) g;
   UPDATE public.automation_flow_runs SET run_status='sleeping',wake_at=now()-interval '89 minutes' WHERE id='${s.runA}';`,"replay");
  const t0=`(now()-interval '90 minutes')`;
  const firstAlert=(kind,startMin,endMin)=>{for(let m=startMin;m<=endMin;m++){check(s.db,`${t0}+make_interval(mins=>${m},secs=>30)`);if(alerts(s.db,`kind='${kind}'`).length)return m;}return null;};
  const m1=firstAlert("worker_http_failure",0,10);
  R.expect(m1!==null&&m1<=2,`O11 P0-1 alert appears at the check ${m1}.5 min after the first 401 (3 rejections seen)`,`first alert at minute ${m1}`);
  const m2=firstAlert("stuck_sleeping_run",1,30);
  R.expect(m2!==null&&m2<=12,`O11 P0-2 alert appears ${m2-1}.5 min after the run's wake_at (wake_at = t0+1 min, warn threshold 10 min)`,`first alert at minute ${m2}`);
  check(s.db,`${t0}+make_interval(mins=>65)`);
  R.expect(alerts(s.db,"kind='stuck_sleeping_run'")[0].severity==="critical","O11 stuck run is critical by minute 65 (60 min threshold)","");
  R.expect(alerts(s.db).length===2,"O11 90 minutes of continuous failure -> exactly 2 alert rows (not 90)",`rows=${alerts(s.db).length}`);
 });
 // O12: schema security
 T("O12","Schema: RLS on, no client access, least privilege, functions service_role only",()=>{
  const db=mk("o12");
  const meta=rows(st,db,`SELECT c.relname,c.relrowsecurity rls,(SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname)::int pol FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN('system_alerts','system_alert_state') ORDER BY 1`);
  R.expect(meta.length===2&&meta.every(m=>m.rls&&m.pol===0),"O12 RLS enabled and 0 policies on system_alerts and system_alert_state",JSON.stringify(meta));
  let bad=[];
  for(const rel of ["system_alerts","system_alert_state","system_alerts_status"])for(const [role,sub] of [["anon",null],["authenticated",null],["authenticated",UA]])
   for(const sql of [`SELECT 1 FROM public.${rel} LIMIT 1`,`INSERT INTO public.${rel} DEFAULT VALUES`,`UPDATE public.${rel} SET ${rel==="system_alert_state"?"updated_at":"title"}=${rel==="system_alert_state"?"updated_at":"title"} WHERE false`,`DELETE FROM public.${rel} WHERE false`]){
    if(rel==="system_alerts_status"&&!/^SELECT/.test(sql))continue;
    const r=tx(st,db,role,sql+";",{sub});if(r.ok||r.state!=="42501")bad.push(`${role} ${rel} ${sql.split(" ")[0]}:${r.state||"ALLOWED"}`);
   }
  R.expect(bad.length===0,"O12 anon/authenticated: every SELECT/INSERT/UPDATE/DELETE on the alert tables and view -> 42501",bad.slice(0,4).join("; ")||"all 42501");
  const sp=Object.fromEntries(["SELECT","INSERT","UPDATE","DELETE","TRUNCATE"].map(p=>[p,val(st,db,`has_table_privilege('service_role','public.system_alerts','${p}')`)]));
  R.expect(sp.SELECT&&!sp.INSERT&&!sp.UPDATE&&!sp.DELETE&&!sp.TRUNCATE,"O12 service_role has SELECT only on system_alerts (no default-ACL over-privilege, ADR-007)",JSON.stringify(sp));
  const fn=[["flow_observability_check","public.flow_observability_check(timestamptz,interval,integer,integer,interval,interval,interval)"],["system_alert_ack","public.system_alert_ack(bigint,text,text)"],["system_alerts_prune","public.system_alerts_prune(interval)"]];
  let fbad=[];
  for(const [n,sig] of fn){
   for(const role of ["anon","authenticated","public"])if(val(st,db,`has_function_privilege('${role}','${sig}','EXECUTE')`))fbad.push(`${n}:${role}`);
   if(!val(st,db,`has_function_privilege('service_role','${sig}','EXECUTE')`))fbad.push(`${n}:service_role missing`);
  }
  R.expect(fbad.length===0,"O12 the 3 functions: EXECUTE for service_role only (anon/authenticated/PUBLIC none)",fbad.join(",")||"ok");
  const call=tx(st,db,"authenticated",`SELECT public.flow_observability_check();`,{sub:UA});
  R.expect(!call.ok&&call.state==="42501","O12 authenticated calling the detector -> 42501",call.err.split("\n")[0]);
  const meta2=rows(st,db,`SELECT p.proname,p.prosecdef,array_to_string(p.proconfig,',') cfg FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN('flow_observability_check','system_alert_ack','system_alerts_prune') ORDER BY 1`);
  R.expect(meta2.every(m=>m.prosecdef&&m.cfg==='search_path=""'),"O12 SECURITY DEFINER functions pin search_path=''",JSON.stringify(meta2));
  const tv=tableViolations(st,db).filter(v=>/^system_/.test(v.relname)),ev=execViolations(st,db).filter(v=>/system_|observability/.test(v.proname));
  R.expect(tv.length===0&&ev.length===0,"O12 catalog sweep (client grants on tables / EXECUTE on functions) is clean for the new objects",`tables=${tv.length} functions=${ev.length}`);
  const invalid=tx(st,db,SR,`SELECT public.flow_observability_check(now(),interval '0 seconds');`);
  R.expect(!invalid.ok&&invalid.state==="22023","O12 invalid parameters rejected (22023)",invalid.err.split("\n")[0]);
 });
 // O13: missing pg_net source degrades visibly, never silently
 T("O13","No pg_net response log -> P0-2 still works and the heartbeat says the HTTP source is absent",()=>{
  const s=seeded(st,"o13");run(st,s.db,`DROP TABLE net._http_response;`,"drop");stick(s.db,s.runA,30);
  const r=check(s.db);
  R.expect(r.http_source_present===false&&alerts(s.db).length===1&&alerts(s.db)[0].kind==="stuck_sleeping_run","O13 without net._http_response: no crash, P0-2 alert still raised, http_source_present=false",JSON.stringify(r).slice(0,160));
  R.expect(rows(st,s.db,`SELECT http_source_present FROM public.system_alerts_status`,SR)[0].http_source_present===false,"O13 operator view exposes http_source_present=false","");
 });
}catch(e){
 R.expect(false,"infrastructure/harness: "+e.message.split("\n")[0],e.message.slice(0,400));
}finally{down(st);}
// O14: existing CI checks still pass (baseline schema, unchanged)
for(const f of ["ci_catalog","ci_public_execute","ci_drift"]){
 const r=spawnSync("node",[join(here,"../isolation",f+".mjs")],{encoding:"utf8"});
 R.expect(r.status===0,`O14 tests/isolation/${f}.mjs still passes (exit ${r.status})`,(r.stdout.split("\n").filter(l=>/^==/.test(l))[0]||r.stderr||"").slice(0,160));
}
R.finish();
