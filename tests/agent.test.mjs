import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../lib/store.mjs';
import { Agent } from '../lib/agent.mjs';
import { newProject, targetCompany, splitPatentClaims, validateClaims, reconcileClaimText } from '../lib/domain.mjs';

function context(t){const directory=mkdtempSync(join(tmpdir(),'patent-agent-test-'));const store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});return store;}
async function wait(store,id){for(let i=0;i<100;i++){const r=store.run(id);if(['completed','failed','cancelled'].includes(r.status))return r;await delay(10);}throw new Error('Test run timed out');}
async function waitBatch(agent){for(let i=0;i<200;i++){const batch=agent.batchStatus();if(['completed','failed','cancelled'].includes(batch?.status))return batch;await delay(10);}throw new Error('Batch run timed out');}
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
  const resumed=new Agent(store,config,{modelFactory:(_c,_s,onCall)=>({json:async(_task,data,_schema,name)=>{resumedCalls.push(name);onCall('model');return {parentNumbers:[],dependencyMode:'any',features:[{label:`特征${data.claimNumber}`,text:data.claimText}]};}})});
  run=resumed.start(p.id,'parse');result=await wait(store,run.id);assert.equal(result.status,'completed');assert.deepEqual(resumedCalls,['patent_claim_2','patent_claim_3']);const saved=store.project(p.id);assert.equal(saved.claims.length,3);assert.deepEqual(saved.claims[1].parentNumbers,['1']);assert.deepEqual(saved.claims[2].parentNumbers,['2']);assert.equal(saved.claims[1].dependencySource,'local_rule');
});

test('batch decomposition skips a failed patent and continues with the remaining patents',async t=>{
  const store=context(t),failed=store.saveProject(newProject({title:'Failed patent',patentNumber:'CN-FAIL',claimText:'1. 一种甲装置，包括甲模块。'})),successful=store.saveProject(newProject({title:'Successful patent',patentNumber:'CN-OK',claimText:'1. 一种乙装置，包括乙模块。'}));
  const calls=[];
  const agent=new Agent(store,config,{modelFactory:(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{calls.push(name);onCall('model');if(data.claimText.includes('甲装置'))throw new Error('temporary upstream failure');return {features:[{label:'乙装置',text:data.claimText}]};}})});
  const started=agent.startParseBatch([failed.id,successful.id]);assert.equal(started.total,2);assert.equal(agent.busy(),true);
  const batch=await waitBatch(agent);assert.equal(batch.status,'completed');assert.equal(batch.completed,1);assert.equal(batch.failed,1);assert.equal(batch.modelCalls,2);assert.equal(batch.items[0].status,'failed');assert.equal(batch.items[1].status,'completed');assert.equal(store.project(failed.id).claims.length,0);assert.equal(store.project(successful.id).claims.length,1);assert.deepEqual(calls,['patent_claim_1','patent_claim_1']);assert.equal(agent.busy(),false);
});

test('single-patent decomposition preserves unrelated scan screening and review state',async t=>{
  const store=context(t),selected=store.saveProject(newProject({title:'Selected patent',patentNumber:'CN-ONE',claimText})),other=store.saveProject(newProject({title:'Other patent',patentNumber:'CN-TWO',claimText:'1. 一种通信设备，包括无线模块。'})),capturedAt=new Date().toISOString();
  store.saveScanItem({id:'scan-preserve',title:'Existing public clue',url:'https://example.com/clue',canonicalUrl:'https://example.com/clue',domain:'example.com',text:'A public product document.',sha256:'scan-preserve-sha',kind:'web_extract',sourceType:'manual',lane:'targeted',query:'',targetCompanyId:null,company:'Example',inScope:true,publishedDate:'',capturedAt,firstSeenAt:capturedAt,lastSeenAt:capturedAt,seenCount:1,status:'new',suspicious:false,screening:[{projectId:other.id,patentNumber:other.patentNumber,title:other.title,score:0.7,status:'candidate'}],patentStates:{[other.id]:{status:'ignored',triage:{tier:'high'},agentAssessments:[],suspicious:false,updatedAt:capturedAt}}});
  const scanUpdatedAt=store.scanItem('scan-preserve').updatedAt;
  const agent=new Agent(store,config,{modelFactory:(_settings,_signal,onCall)=>({json:async(_task,data)=>{onCall('model');return {features:[{label:'压力传感器',text:data.claimText}]};}})});
  const run=agent.start(selected.id,'parse'),result=await wait(store,run.id);assert.equal(result.status,'completed');
  const item=store.scanItems().find(value=>value.id==='scan-preserve');assert.equal(item.updatedAt,scanUpdatedAt);assert.ok(item.screening.some(row=>row.projectId===other.id));assert.equal(item.patentStates[other.id].status,'ignored');assert.equal(item.patentStates[other.id].triage.tier,'high');
});

test('continuing after a one-claim source edit calls the model only for that claim',async t=>{
  const store=context(t),original='1. 一种装置，包括甲模块。\n2. 根据权利要求1所述的装置，还包括乙模块。\n3. 根据权利要求2所述的装置，还包括丙模块。',updated='1. 一种装置，包括甲模块。\n2. 根据权利要求1所述的装置，还包括修改后的乙模块。\n3. 根据权利要求2所述的装置，还包括丙模块。',project=newProject({title:'One claim edit',claimText:original});
  project.claims=validateClaims(splitPatentClaims(original).map(claim=>({number:claim.number,text:claim.text,features:[{label:`特征${claim.number}`,text:claim.text}]})),original);reconcileClaimText(project,updated);store.saveProject(project);const calls=[];
  const agent=new Agent(store,config,{modelFactory:(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{calls.push(name);onCall('model');return {features:[{label:'修改后的乙模块',text:data.claimText}]};}})});
  const run=agent.start(project.id,'parse'),result=await wait(store,run.id);assert.equal(result.status,'completed');assert.deepEqual(calls,['patent_claim_2']);assert.equal(result.calls.model,1);assert.deepEqual(store.project(project.id).claims.map(claim=>claim.number),['1','2','3']);
});
