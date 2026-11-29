// S5: tenant A cannot claim / reserve / settle / skip tenant B's outbox effects or delivery attempts.
// Every outbox RPC takes (tenant, outbox id). Calls carrying tenant A with B's outbox id must change nothing.
import {main,seeded,rows,val,fp,SR,A,B,L} from "./lib.mjs";
await main("S5","tenant A cannot claim/settle tenant B's outbox",(st,R)=>{
 const {db,runA,runB}=seeded(st,"s5");
 const ob=rows(st,db,`SELECT id FROM public.automation_flow_outbox WHERE tenant_id='${B}'`)[0].id;
 const oa=rows(st,db,`SELECT id FROM public.automation_flow_outbox WHERE tenant_id='${A}'`)[0].id;
 const calls=[
  ["flow_reserve_outbox_delivery",`public.flow_reserve_outbox_delivery('${A}','${ob}')`,v=>v===false],
  ["flow_finish_outbox_delivery(confirmed)",`public.flow_finish_outbox_delivery('${A}','${ob}','confirmed','mid.x')`,v=>v===false],
  ["flow_fail_outbox_delivery",`public.flow_fail_outbox_delivery('${A}','${ob}','uncertain',NULL,NULL,NULL,NULL,NULL)`,v=>v===false||v===null],
  ["flow_skip_outbox_effect",`public.flow_skip_outbox_effect('${A}','${ob}','manual')`,v=>v===false],
  ["flow_store_outbox_ai_answer",`public.flow_store_outbox_ai_answer('${A}','${ob}','${B}','enc:v1:x')`,v=>v===false],
  ["flow_apply_internal_effect",`public.flow_apply_internal_effect('${A}','${ob}')`,v=>v===false||v===null],
 ];
 for(const [name,expr,okv] of calls){
  const before=fp(st,db);
  let v,err=null;
  try{v=val(st,db,expr,SR);}catch(e){err=e.message.split("\n").find(l=>/ERROR/.test(l))||e.message.slice(0,100);}
  // Either a refusal (false/NULL) or a rejecting exception is acceptable; ANY change is a FAIL.
  R.expect(fp(st,db)===before&&(err!==null||okv(v)),`${name}(tenant A, outbox of B): refused, no row changed`,`returned=${err?"exception: "+err:JSON.stringify(v)}`);
 }
 const ai=rows(st,db,`SELECT * FROM public.flow_claim_outbox_ai('${A}','${ob}',3,60)`,SR);
 const b0=fp(st,db);
 R.expect(fp(st,db)===b0&&(ai.length===0||ai.every(r=>r.outcome!=="claimed")),"flow_claim_outbox_ai(tenant A, outbox of B): no claim granted",`rows=${JSON.stringify(ai)}`);
 R.expect(val(st,db,`(SELECT delivery_status FROM public.automation_flow_outbox WHERE id='${ob}')`)==="pending"&&
  val(st,db,`(SELECT count(*) FROM public.automation_flow_delivery_attempts WHERE tenant_id='${B}')`)===0,
  "B's outbox row still pending, no delivery attempt created for B","");
 // positive control: the owning tenant CAN reserve its own effect (so refusals above are meaningful)
 const own=val(st,db,`public.flow_reserve_outbox_delivery('${B}','${ob}')`,SR);
 R.expect(own===true,"positive control: flow_reserve_outbox_delivery(tenant B, outbox of B) -> true",`returned=${own}`);
 // and A still cannot settle B's now-leased row
 const b1=fp(st,db);
 const fin=val(st,db,`public.flow_finish_outbox_delivery('${A}','${ob}','confirmed','mid.x')`,SR);
 R.expect(fin===false&&fp(st,db)===b1,"flow_finish_outbox_delivery(tenant A, B's LEASED effect) -> false, lease intact",`returned=${fin}`);
});
