// CI check (standalone, exit 0/1): the schema built from repo fixtures + migrations equals the PRODUCTION manifest
// tests/isolation/schema/live_manifest.json (extracted read-only from production 2026-11-29): per Flow function the md5 of
// prosrc, SECURITY DEFINER flag, pinned search_path and ACL; per runtime table the md5 of columns, constraints and indexes, and the ACL.
// Known, accepted differences live in drift_allowlist.json with a reason; anything else fails.
import {main,clone,rows,md5,HERE,L} from "./lib.mjs";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
await main("ci_drift","built schema equals the production manifest (functions + 6 runtime tables)",(st,R)=>{
 const db=clone(st,"cid");
 const live=JSON.parse(readFileSync(join(HERE,"schema/live_manifest.json"),"utf8"));
 const allow=existsSync(join(HERE,"drift_allowlist.json"))?JSON.parse(readFileSync(join(HERE,"drift_allowlist.json"),"utf8")):{};
 const drift=[];
 const fns=rows(st,db,`SELECT p.proname n,p.prosrc src,md5(p.prosrc) m,md5(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g'))) w,p.prosecdef sd,coalesce(array_to_string(p.proconfig,','),'') cfg,coalesce(p.proacl::text,'null') acl
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' AND (p.prosrc ~* 'automation_flow_|automation_message_claims|automation_inbound' OR p.proname ~* 'flow|automation')`);
 const built=Object.fromEntries(fns.map(f=>[f.n,f]));
 for(const [n,l] of Object.entries(live.functions)){
  const b=built[n];
  if(!b){drift.push({id:`fn:${n}:missing`,msg:`function ${n} exists in production but not in the built schema`});continue;}
  // Tiers: identical -> whitespace/line-endings only -> SQL comments only (heuristic: '--' to end of line) -> semantic.
  const noComments=md5(b.src.split("\n").map(x=>x.replace(/\s*--.*$/,"")).filter(x=>x.trim()!=="").join("\n").replace(/\r/g,"").replace(/\s+/g," ").trim());
  if(b.w!==l.prosrc_ws_md5&&noComments===l.prosrc_ws_md5)drift.push({id:`fn:${n}:comments`,msg:`function ${n}: body differs only in SQL comments (production body has none; built ${b.w} vs production ${l.prosrc_ws_md5})`});
  else if(b.w!==l.prosrc_ws_md5)drift.push({id:`fn:${n}:body`,msg:`function ${n}: body differs beyond whitespace and comments (built ${b.w} vs production ${l.prosrc_ws_md5})`});
  else if(b.m!==l.prosrc_md5)drift.push({id:`fn:${n}:whitespace`,msg:`function ${n}: body differs only in whitespace/line endings (built ${b.m} vs production ${l.prosrc_md5})`});
  if(b.sd!==l.secdef)drift.push({id:`fn:${n}:secdef`,msg:`function ${n}: SECURITY DEFINER built=${b.sd} production=${l.secdef}`});
  if(b.cfg!=='search_path=""')drift.push({id:`fn:${n}:search_path`,msg:`function ${n}: search_path not pinned (${b.cfg})`});
  if(b.acl!==l.acl)drift.push({id:`fn:${n}:acl`,msg:`function ${n}: ACL built=${b.acl} production=${l.acl}`});
 }
 for(const n of Object.keys(built))if(!live.functions[n])drift.push({id:`fn:${n}:extra`,msg:`function ${n} exists in the built schema but not in production`});
 for(const [t,l] of Object.entries(live.tables)){
  const r=rows(st,db,`SELECT md5(coalesce((SELECT string_agg(a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),''),'|' ORDER BY a.attname) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),'')) cols,
   md5(coalesce((SELECT string_agg(conname||':'||pg_get_constraintdef(k.oid),'|' ORDER BY conname) FROM pg_constraint k WHERE k.conrelid=c.oid),'')) cons,
   md5(coalesce((SELECT string_agg(pg_get_indexdef(i.indexrelid),'|' ORDER BY pg_get_indexdef(i.indexrelid)) FROM pg_index i WHERE i.indrelid=c.oid),'')) idx,
   coalesce(c.relacl::text,'null') acl FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname='${t}'`)[0];
  if(!r){drift.push({id:`tbl:${t}:missing`,msg:`table ${t} missing in the built schema`});continue;}
  if(r.cols!==l.columns_md5)drift.push({id:`tbl:${t}:columns`,msg:`table ${t}: columns differ from production`});
  if(r.cons!==l.constraints_md5)drift.push({id:`tbl:${t}:constraints`,msg:`table ${t}: constraints differ from production`});
  if(r.idx!==l.indexes_md5)drift.push({id:`tbl:${t}:indexes`,msg:`table ${t}: indexes differ from production`});
  if(r.acl!==l.acl)drift.push({id:`tbl:${t}:acl`,msg:`table ${t}: ACL built=${r.acl} production=${l.acl}`});
 }
 // ACLs: production is PostgreSQL 17, which adds the MAINTAIN privilege ('m'); the local cluster is PG16. Compare without it.
 const acl=x=>String(x).replace(/=([a-zA-Z*]+)\//g,(_,p)=>"="+p.replace(/m/g,"")+"/");
 for(const d of drift.filter(d=>/:acl$/.test(d.id))){const mm=/built=(\S+) production=(\S+)$/.exec(d.msg);if(mm&&acl(mm[1])===acl(mm[2]))d.ignore=true;}
 drift.splice(0,drift.length,...drift.filter(d=>!d.ignore));
 const accepted=drift.filter(d=>allow[d.id]),open=drift.filter(d=>!allow[d.id]);
 console.log(`        compared ${Object.keys(live.functions).length} functions and ${Object.keys(live.tables).length} tables; drift items: ${drift.length} (accepted ${accepted.length}, open ${open.length})`);
 for(const d of accepted)R.finding("accepted-drift",d.msg,`allowlist: ${allow[d.id]}`);
 for(const d of open)R.expect(false,d.msg,"not in drift_allowlist.json");
 R.expect(open.length===0,`no unaccepted drift between the built schema and production (${Object.keys(live.functions).length} functions, ${Object.keys(live.tables).length} tables)`,`open=${open.length}`);
});
