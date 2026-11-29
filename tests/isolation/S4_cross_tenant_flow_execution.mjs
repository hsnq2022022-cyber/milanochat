// S4: tenant A cannot execute (start / resume / supersede) tenant B's flow.
// Table-driven forged calls into the start RPCs, in both canary modes, in the style of
// tests/flow-claim-begin-durable-run.test.mjs test 8, plus resume and supersede. After every call the
// whole Flow data set must be byte-identical (fingerprint) and no row must have been created.
import {main,seeded,rows,val,fp,startSql,event,run,SR,A,B,ACC,ACCB,L,J} from "./lib.mjs";
await main("S4","tenant A cannot execute tenant B's flow",(st,R)=>{
 const {db,ea,eb,runA,runB}=seeded(st,"s4");
 // fresh unclaimed events for each tenant so the claim step would succeed if the tenant checks were missing
 const na=event(st,db,"a2",A,ACC),nb=event(st,db,"b2",B,ACCB);
 const FOREIGN="99999999-9999-4999-8999-999999999999";
 const cases=[
  ["tenant A + B's flow key",na,{flow:"bflow"}],
  ["tenant A + B's account",na,{acc:ACCB}],
  ["tenant A + B's conversation",na,{conv:nb.conv}],
  ["tenant A + B's inbound message",na,{msg:nb.msg}],
  ["tenant A call carrying B's whole event",nb,{tenant:A}],
  ["tenant B call carrying A's whole event",na,{tenant:B}],
  ["B's event under A's tenant + A's flow",nb,{tenant:A,flow:"buttons"}],
  ["unknown conversation",na,{conv:FOREIGN}],["unknown account",na,{acc:FOREIGN}],["forged provider event id",na,{mid:"mid.forged"}],
  ["other platform",na,{platform:"facebook"}],
 ];
 let n=0,bad=[];
 for(const canary of [true,false]){
  if(!canary)run(st,db,`UPDATE public.automation_flow_tenant_switches SET test_only=true WHERE tenant_id IN('${A}','${B}');`,"test mode");
  for(const [label,e,o] of cases){
   const before=fp(st,db);
   const r=rows(st,db,startSql(e,{canary,...o}),SR);n++;
   if(r.length!==0||fp(st,db)!==before)bad.push(`${label} canary=${canary}: rows=${JSON.stringify(r)} changed=${fp(st,db)!==before}`);
  }
 }
 R.expect(bad.length===0,`${n} forged cross-tenant start calls (11 cases x 2 modes): no row returned, no row written`,bad.slice(0,3).join("; ")||`${n}/${n} no-op`);
 const act=rows(st,db,`SELECT id FROM public.automation_flow_runs WHERE tenant_id='${A}' AND run_status IN('ready','awaiting_input','sleeping')`).map(r=>r.id);
 R.expect(act.length===1&&act[0]===runA,"tenant A's own run untouched; no extra run created",`A active runs=${act.length}`);
 // resume: tenant A trying to resume B's awaiting run
 const before=fp(st,db);
 const res=rows(st,db,`SELECT public.flow_resume_button_run('${A}','${runB}','mid.x','${nb.msg}',1,'choose','yes',2,'completed','{}'::jsonb,NULL,'[]'::jsonb) AS v`,SR)[0].v;
 R.expect((res===false||res===null)&&fp(st,db)===before,"flow_resume_button_run(tenant A, run of B) -> refused, no change",`returned=${JSON.stringify(res)}`);
 // supersede: A asking to supersede runs in B's conversation
 const sup=rows(st,db,`SELECT public.flow_begin_durable_run_superseding('${A}','${ACCB}','${nb.conv}','${nb.msg}','mid.b2','bflow',1,'start','choose',1,'awaiting_input','{}'::jsonb,NULL,'[]'::jsonb) AS v`,SR)[0].v;
 R.expect(sup===null&&fp(st,db)===before,"flow_begin_durable_run_superseding(tenant A, B's account/conversation) -> NULL, B's run not superseded",`returned=${JSON.stringify(sup)}`);
 R.expect(val(st,db,`(SELECT run_status FROM public.automation_flow_runs WHERE id='${runB}')`)==="awaiting_input","B's run still awaiting_input","");
 // positive control: B's own new event starts
 const okr=rows(st,db,startSql(nb,{canary:false}),SR);
 R.expect(okr.length===1&&okr[0].acquired===true,"positive control: tenant B can start its own flow with its own event",JSON.stringify(okr).slice(0,120));
});
