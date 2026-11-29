// Runs the whole isolation suite against ONE ephemeral local PG16 (bootstrapped once) and prints a result table.
//   node tests/isolation/run_all.mjs [results.jsonl]
// Exit code 1 if any scenario or CI check FAILs. Never connects to any remote host.
import {up,down} from "./lib.mjs";
import {spawnSync} from "node:child_process";
import {writeFileSync,readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
const here=dirname(fileURLToPath(import.meta.url));
const FILES=["S1_client_denied_tables","S2_client_denied_functions","S3_cross_tenant_runs_read","S4_cross_tenant_flow_execution",
 "S5_cross_tenant_outbox","S6_cross_tenant_activation_fk","S7_outbox_idempotency_tenant_scoped","N1_claim_id_bearer",
 "N3_service_role_delete_claims","CATALOG_client_grants_sweep","ci_catalog","ci_public_execute","ci_drift"];
const tmp=mkdtempSync(join(tmpdir(),"iso-run-"));
const stateFile=join(tmp,"state.json"),results=process.argv[2]||join(tmp,"results.jsonl");
writeFileSync(results,"");
const st=up({label:"isorun"});
writeFileSync(stateFile,JSON.stringify(st));
console.log(`PostgreSQL ${st.version} (ephemeral, unix socket only)`);
let bad=0;
try{
 for(const f of FILES){
  const r=spawnSync("node",[join(here,f+".mjs")],{encoding:"utf8",env:{...process.env,ISO_STATE:stateFile,ISO_RESULTS:results}});
  process.stdout.write(r.stdout);if(r.stderr)process.stderr.write(r.stderr);
  if(r.status!==0)bad++;
 }
}finally{down(st);}
const res=readFileSync(results,"utf8").trim().split("\n").filter(Boolean).map(l=>JSON.parse(l));
console.log("\n| Scenario | Status | pass | fail | findings | skip |\n|---|---|---|---|---|---|");
for(const r of res){const c=s=>r.items.filter(i=>i.status===s).length;console.log(`| ${r.id} | ${r.status} | ${c("PASS")} | ${c("FAIL")} | ${c("FINDING")} | ${c("SKIP")} |`);}
rmSync(tmp,{recursive:true,force:true});
process.exit(bad?1:0);
