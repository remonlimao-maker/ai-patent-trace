import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../lib/store.mjs';
import { Agent } from '../lib/agent.mjs';
import { newProject, targetCompany } from '../lib/domain.mjs';

function context(t){const directory=mkdtempSync(join(tmpdir(),'patent-agent-test-'));const store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});return store;}
async function wait(store,id){for(let i=0;i<100;i++){const r=store.run(id);if(['completed','failed','cancelled'].includes(r.status))return r;await delay(10);}throw new Error('Test run timed out');}
const claimText='1. 一种设备，包括压力传感器。';
const config=()=>({apiKey:'test-key',model:'test-model',tavilyKey:'test-search',apiStyle:'responses'});
test('real discovery executes parse → search → candidate → compare → supplement',async t=>{
  const store=context(t),project=store.saveProject(newProject({title:'Test',claimText}));
  const company=targetCompany({name:'Test',aliases:'Test Corp',markets:'中国',productLines:'Sensors',priority:'high'});store.saveScope({targetCompanies:[company]});
  const calls=[], searches=[];
  const agent=new Agent(store,config,{
    modelFactory:(_c,_s,onCall)=>({json:async(_task,data,_schema,name)=>{
      calls.push(name);onCall('model');
      if(name==='patent_claim_1')return {parentNumbers:[],dependencyMode:'all',features:[{label:'压力传感器',text:claimText}]};
      if(name==='search_plan'){assert.equal(data.targetCompanies[0].name,'Test');return {queries:['P1 pressure sensor']};}
      if(name==='product_candidates')return {products:[{name:'Test product',company:'Test Corp',model:'P1',version:'v1',sourceId:data.sources[0].id,identityQuote:'P1 contains a sensor.'}]};
      return {mappings:[{featureId:'C1-F1',status:'unknown',reason:'Need pressure detail',gap:'Need manual',evidence:[]}]};
    }}),
    searchFactory:(_key,_signal,onCall)=>({search:async query=>{searches.push(query);onCall('search');return [{title:'P1 manual',url:'https://example.com/p1',text:'P1 contains a sensor.',kind:'web_extract'}];}})
  });
  let run=agent.start(project.id,'parse'),result=await wait(store,run.id);assert.equal(result.status,'completed');
  const approved=store.project(project.id);approved.claimsApproved=true;approved.claimsApprovedAt=new Date().toISOString();approved.claimsApprovedBy='tester';store.saveProject(approved);
  run=agent.start(project.id,'discover');result=await wait(store,run.id);
  assert.equal(result.status,'completed');assert.equal(result.calls.search,2);assert.equal(result.calls.model,3);
  const p=store.project(project.id);assert.equal(p.products.length,1);assert.equal(p.products[0].company,'Test');assert.equal(p.products[0].targetCompanyId,company.id);assert.ok(searches.every(query=>query.includes('Test')));assert.equal(p.mappings[0].status,'unknown');assert.equal(p.isDemo,false);assert.equal(p.legalStatus,'unverified');assert.equal(p.claimsApproved,true);
  assert.deepEqual(calls,['patent_claim_1','search_plan','product_candidates','feature_comparison']);
});
test('missing credentials fail before creating a task; no silent demo fallback',t=>{
  const store=context(t),p=store.saveProject(newProject({title:'Test',claimText}));const a=new Agent(store,()=>({}));
  assert.throws(()=>a.start(p.id,'parse'),/API/);assert.equal(store.runs(p.id).length,0);
});
test('product analysis cannot start until the claim breakdown is explicitly approved',t=>{
  const store=context(t),p=store.saveProject(newProject({title:'Approval gate',claimText})),agent=new Agent(store,config);
  assert.throws(()=>agent.start(p.id,'analyze'),/确认拆解无误并启用/);assert.equal(store.runs(p.id).length,0);
});
test('patent decomposition uses the submitter provider instead of the last edited reviewer',async t=>{
  const store=context(t),p=store.saveProject(newProject({title:'Routed decomposition',claimText})),seen=[];
  const getSettings=provider=>provider?{provider,apiKey:provider==='deepseek'?'submitter-key':'reviewer-key',model:provider==='deepseek'?'deepseek-test':'glm-5.3',apiStyle:'chat'}:{provider:'zhipu_glm',apiKey:'reviewer-key',model:'glm-5.3',apiStyle:'chat',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const agent=new Agent(store,getSettings,{modelFactory:settings=>{seen.push(settings.provider);return {json:async()=>({parentNumbers:[],dependencyMode:'all',features:[{label:'压力传感器',text:claimText}]})};}});
  const run=agent.start(p.id,'parse'),result=await wait(store,run.id);
  assert.equal(result.status,'completed');assert.deepEqual(seen,['deepseek']);assert.equal(result.model,'deepseek-test');
});
test('project agents do not start while the global scanner is running',t=>{
  const store=context(t),p=store.saveProject(newProject({title:'Test',claimText})),agent=new Agent(store,config,{canStart:()=>false});
  assert.throws(()=>agent.start(p.id,'parse'),/公开扫描正在运行/);assert.equal(store.runs(p.id).length,0);
});
test('cancelled tasks cannot commit late model results',async t=>{
  const store=context(t),p=store.saveProject(newProject({title:'Test',claimText}));let resolve;
  const agent=new Agent(store,config,{modelFactory:()=>({json:()=>new Promise(r=>{resolve=r;})})});
  const run=agent.start(p.id,'parse');while(!resolve)await delay(5);
  agent.cancel(run.id);assert.equal(store.busy(p.id),true);
  resolve({claims:[{number:'1',text:claimText,parentNumbers:[],features:[{label:'压力传感器',text:claimText}]}]});
  const final=await wait(store,run.id);assert.equal(final.status,'cancelled');assert.equal(store.project(p.id).claims.length,0);
});
test('failed models preserve original project data',async t=>{
  const store=context(t),p=store.saveProject(newProject({title:'Test',claimText}));
  const agent=new Agent(store,config,{modelFactory:()=>({json:async()=>{throw new Error('secret upstream detail');}})});
  const run=agent.start(p.id,'parse'),result=await wait(store,run.id);
  assert.equal(result.status,'failed');assert.ok(!result.error.includes('secret'));assert.equal(store.project(p.id).claimText,claimText);
});

test('incremental claim parsing saves progress and resumes without repeating completed model calls',async t=>{
  const store=context(t),text='1. 一种装置，包括甲模块。\n2. 根据权利要求1所述的装置，还包括乙模块。\n3. 根据权利要求2所述的装置，还包括丙模块。',p=store.saveProject(newProject({title:'Incremental',claimText:text}));
  const firstCalls=[];
  const first=new Agent(store,config,{modelFactory:(_c,_s,onCall)=>({json:async(_task,data,_schema,name)=>{firstCalls.push(name);onCall('model');if(name==='patent_claim_2')throw new Error('temporary model failure');return {parentNumbers:[],dependencyMode:'all',features:[{label:'装置',text:data.claimText}]};}})});
  let run=first.start(p.id,'parse'),result=await wait(store,run.id);assert.equal(result.status,'failed');assert.deepEqual(firstCalls,['patent_claim_1','patent_claim_2']);assert.equal(store.project(p.id).claims.length,1);assert.match(result.error,/已保存 1 项/);
  const resumedCalls=[];
  const resumed=new Agent(store,config,{modelFactory:(_c,_s,onCall)=>({json:async(_task,data,_schema,name)=>{resumedCalls.push(name);onCall('model');const number=data.claimNumber;return {parentNumbers:number==='2'?['1']:number==='3'?['2']:[],dependencyMode:'all',features:[{label:`特征${number}`,text:data.claimText}]};}})});
  run=resumed.start(p.id,'parse');result=await wait(store,run.id);assert.equal(result.status,'completed');assert.deepEqual(resumedCalls,['patent_claim_2','patent_claim_3']);assert.equal(store.project(p.id).claims.length,3);
});
