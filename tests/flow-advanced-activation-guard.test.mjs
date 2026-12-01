import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
test("published advanced buttons and delays require separate, exact-account, real sender release",()=>{
 const p=readFileSync("supabase/functions/flow-publication/activationGates.ts","utf8");
 assert.match(p,/env\("FLOW_DURABLE_ACTIVATION_READY"\)==="true"/);
 assert.match(p,/env\("FLOW_DURABLE_INGRESS_ENABLED"\)==="true"/);
 assert.match(p,/const registry=await durableRegistryStatus\(client,scope\);/); // ADR-012: the operator registry (exact tenant, account, platform) selects the durable engine
 assert.match(p,/const registered=registry==="registered";/);
 assert.doesNotMatch(p,/durableAccountAllowedFromEnv|FLOW_DURABLE_CANARY_ACCOUNT_ID/);
 assert.match(p,/const rawDocument:unknown=publication\.document/);
 // The account's own platform: WhatsApp / Facebook graphs only under FLOW_MULTICHANNEL_ENABLED (flowDurableIngress.ts).
 assert.match(p,/supportedDurableDocument\(rawDocument,scope\.platform\)/);
 assert.match(p,/if\(!durable\)\{/);
 assert.match(p,/if\(!simpleFlowDocumentSupported\(publication\.document,scope\.platform\)\)/);
 // DM production approval: Instagram, or WhatsApp / Facebook while FLOW_MULTICHANNEL_ENABLED is on.
 assert.match(p,/const production=productionDmActivationAuthorized\(\n\s*scope\.platform,globalSwitch\.data\?\.enabled,\n\s*tenantSwitch\.data\?\.enabled,tenantSwitch\.data\?\.production_approved,\n\s*switches\.multichannelEnabled\);/);
 assert.match(p,/const durableBase=production&&durableGraph&&/);
});
test("activation guard derives the buttons/scheduler requirement from the same durable whitelist",()=>{
 const p=readFileSync("supabase/functions/flow-publication/activationGates.ts","utf8");
 const start=p.indexOf("const rawDocument:unknown=publication.document");
 const guard=p.slice(start,p.indexOf("if(!durable){",start));
 assert.match(guard,/const needs=durableGraph\?durableRuntimeNeeds\(rawDocument\):\{buttons:true,scheduler:true\};/);
 assert.match(guard,/\(!needs\.buttons\|\|env\("FLOW_RICH_BUTTONS_ENABLED"\)==="true"\)&&/);
 assert.match(guard,/\(!needs\.scheduler\|\|env\("FLOW_DURABLE_SCHEDULER_ENABLED"\)==="true"\);/);
 assert.doesNotMatch(guard,/n\.data\.kind==="question"/,"no shape-specific shortcut");
});
test("facebook comment flows: server-owned flags, stored comment graph, DM gating unchanged",()=>{
 const p=readFileSync("supabase/functions/flow-publication/index.ts","utf8");
 // Both flags come from the Edge env only, fail-closed.
 assert.match(p,/commentAutomationEnabled:env\("FLOW_COMMENT_AUTOMATION_ENABLED"\)==="true",\n\s*multichannelEnabled:env\("FLOW_MULTICHANNEL_ENABLED"\)==="true"/);
 const start=p.indexOf('if(action==="activate"||action==="rollback")');
 const branch=p.slice(start,p.indexOf('return error("Unknown action",400)'));
 // The gates live in activationGates.ts; the branch evaluates them before its only activation RPC.
 assert.ok(branch.indexOf("await evaluateActivationGates({")>0&&
  branch.indexOf("await evaluateActivationGates({")<branch.indexOf('client.rpc("flow_activate_revision"'));
 assert.equal(branch.split('client.rpc("flow_activate_revision"').length,2);
 assert.match(branch,/if\(!gate\.ok\)return respond\(gate\.body,gate\.status\);/);
 const block=readFileSync("supabase/functions/flow-publication/activationGates.ts","utf8");
 assert.doesNotMatch(block,/\.rpc\(|\.insert\(|\.update\(|\.delete\(/);
 assert.match(block,/if\(!canary&&!production&&!testMode&&!commentPlatformAuthorized\)\n\s*return error\("Publication activation is disabled",423\);/);
 // Comment branch needs the stored document's comment plan; no instagram hardcode.
 const cStart=block.indexOf("const commentGraph=");
 const comment=block.slice(cStart,block.indexOf("if(commentFlow)",cStart));
 assert.match(comment,/commentFlowPlan\(rawDocument,scope\.platform\)!==null/);
 assert.match(comment,/switches\.commentAutomationEnabled/);
 assert.match(comment,/commentGraph&&commentPlatformAuthorized&&/);
 assert.doesNotMatch(comment,/platform==="instagram"/);
 // Any non-comment flow: exactly the previous DM rule before the simple/durable path.
 const after=block.slice(block.indexOf("if(commentFlow)"));
 const dmRule=after.search(/if\(!canary&&!production&&!testMode\)\n\s*return error\("Publication activation is disabled",423\);/);
 assert.ok(dmRule>0&&dmRule<after.indexOf("if(!durable){"));
 // Accounts: canActivate keeps the DM rule; comments are a separate hint.
 // ADR-011 Q1: the DM rule is production OR database test mode (basic set only).
 // WhatsApp / Facebook DM: only under FLOW_MULTICHANNEL_ENABLED (productionDmActivationAuthorized).
 assert.match(p,/canActivate:accountReady&&\n\s*\(productionDmActivationAuthorized\(a\.platform,globalSwitch\.data\?\.enabled,\n\s*tenantSwitch\.data\?\.enabled,tenantSwitch\.data\?\.production_approved,switches\.multichannelEnabled\)\|\|\n\s*testModeActivationAuthorized\(a\.platform,/);
 assert.match(p,/canActivateComments:accountReady&&/);
});
