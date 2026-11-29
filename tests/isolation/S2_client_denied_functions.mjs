// S2: anon / authenticated / PUBLIC have no EXECUTE on any of the 48 Flow functions.
// Proves: every Flow RPC (none of which checks auth.uid() or the caller role itself) is reachable only by service_role.
import {main,clone,tx,flowFunctions,execViolations,rows,UA} from "./lib.mjs";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {HERE} from "./lib.mjs";
await main("S2","anon/authenticated denied EXECUTE on all 48 Flow functions",(st,R)=>{
 const db=clone(st,"s2");
 const live=JSON.parse(readFileSync(join(HERE,"schema/live_manifest.json"),"utf8"));
 const fns=flowFunctions(st,db);
 const names=fns.map(f=>f.proname);
 R.expect(fns.length===48,`function set has exactly 48 functions (production count 2026-11-29)`,`built=${fns.length}`);
 const missing=Object.keys(live.functions).filter(n=>!names.includes(n)),extra=names.filter(n=>!live.functions[n]);
 R.expect(missing.length===0&&extra.length===0,"function names equal the production manifest",`missing=[${missing}] extra=[${extra}]`);
 const bad=execViolations(st,db);
 R.expect(bad.length===0,"0 functions executable by anon, authenticated or PUBLIC (catalog check, has_function_privilege + proacl)",
  bad.slice(0,5).map(b=>`${b.proname}:${b.anon?"anon ":""}${b.authenticated?"auth ":""}${b.public_exec?"PUBLIC":""}`).join("; ")||"0 violations");
 // Behavioural: actually call every function as anon and authenticated; each must fail with 42501 BEFORE running.
 let n=0,leaks=[];
 for(const f of fns){
  for(const [role,sub] of [["anon",null],["authenticated",UA]]){
   // Build a call with NULL for each argument; the privilege check happens before argument evaluation.
   const argc=Number(rows(st,db,`SELECT pronargs::int a FROM pg_proc WHERE oid='${f.sig}'::regprocedure`)[0].a);
   const kind=rows(st,db,`SELECT prokind k FROM pg_proc WHERE oid='${f.sig}'::regprocedure`)[0].k;
   const isTrigger=rows(st,db,`SELECT prorettype='trigger'::regtype AS t FROM pg_proc WHERE oid='${f.sig}'::regprocedure`)[0].t;
   if(isTrigger){continue;} // trigger functions cannot be called directly (checked by the catalog test above)
   const call=`SELECT * FROM public.${f.proname}(${Array(argc).fill("NULL").join(",")});`;
   const r=tx(st,db,role,call,{sub});n++;
   // NULL args may be ambiguous for overloads; a 42725/42883 would mean the call never reached the ACL check.
   if(r.ok||r.state!=="42501")leaks.push(`${role} ${f.proname}: ${r.ok?"EXECUTED":r.state}`);
  }
 }
 R.expect(leaks.length===0,`${n} direct calls as anon/authenticated all denied with 42501 (triggers excluded)`,leaks.slice(0,4).join("; ")||`${n}/${n} -> 42501`);
});
