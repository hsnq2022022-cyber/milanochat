// Bootstrap / tear down the ephemeral local PG16 used by the isolation suite.
//   node tests/isolation/setup.mjs up   [state-file]   -> starts cluster, applies the chain, writes state JSON
//   node tests/isolation/setup.mjs down [state-file]   -> stops and deletes the cluster
//   node tests/isolation/setup.mjs smoke               -> up, print version + object counts, down
import {up,down,psql,rows} from "./lib.mjs";
import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const [cmd,file=join(tmpdir(),"iso-state.json")]=process.argv.slice(2);
if(cmd==="up"){const st=up({label:"iso"});writeFileSync(file,JSON.stringify(st));console.log(`up: PostgreSQL ${st.version} socket=${st.dir} state=${file}`);}
else if(cmd==="down"){if(existsSync(file)){down(JSON.parse(readFileSync(file,"utf8")));console.log("down: cluster removed");}}
else if(cmd==="smoke"){
 const st=up({label:"smoke"});
 try{
  console.log("version:",st.version);
  console.log(JSON.stringify(rows(st,"base",`SELECT
   (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname LIKE 'flow\\_%' OR proname IN ('consume_flow_reply','reject_automation_flow_revision_mutation')))::int AS flow_functions,
   (SELECT string_agg(relname,',' ORDER BY relname) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname LIKE 'automation\\_%') AS tables`)));
 }finally{down(st);}
}else{console.error("usage: setup.mjs up|down|smoke [state-file]");process.exit(2);}
