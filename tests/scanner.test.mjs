import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { Scanner, assessPublicEvidence, attributeTargetCompany, buildScanQueries, canonicalURL, classifyPublicSource, defaultMonitoringConfig, excludedCompanyForResult, excludedTargetCompany, normalizeMonitoringConfig } from '../lib/scanner.mjs';
import { AppError, targetCompany } from '../lib/domain.mjs';
import { createDemo } from '../lib/demo.mjs';
import { indexPatent } from '../lib/vector.mjs';

const waitFor=async predicate=>{for(let i=0;i<500;i++){const value=predicate();if(value)return value;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('timed out');};

test('target company attribution requires an official domain or strong third-party evidence',()=>{
  const nokia=targetCompany({name:'诺基亚',aliases:'Nokia',website:'https://www.nokia.com'});
  assert.equal(attributeTargetCompany({title:'Device power saving in 5G',url:'https://www.nokia.com/blog/power-saving',text:'BWP adaptation'},nokia)?.id,nokia.id);
  assert.equal(attributeTargetCompany({title:'Nokia AirScale teardown',url:'https://lab.example/teardown',text:'Independent analysis'},nokia)?.id,nokia.id);
  assert.equal(attributeTargetCompany({title:'Network slicing dissertation',url:'https://theses.hal.science/paper.pdf',text:'Sorbonne University. Examiner: Dr. A (Nokia Bell Labs, France).'},nokia),null);
  assert.equal(attributeTargetCompany({title:'Independent product analysis',url:'https://lab.example/report',text:'Nokia AirScale was measured. The Nokia radio was tested under load.'},nokia)?.id,nokia.id);
});

test('excluded companies match official and third-party headlines without scanning body mentions',()=>{
  const excluded=['华为','Huawei','中兴','ZTE'];
  assert.equal(excludedCompanyForResult({title:'5G Antenna White Paper',url:'https://carrier.huawei.com/whitepaper.pdf'},excluded),'Huawei');
  assert.equal(excludedCompanyForResult({title:'Huawei AAU5613 teardown',url:'https://lab.example/report'},excluded),'Huawei');
  assert.equal(excludedCompanyForResult({title:'ZTE Open RAN technical whitepaper',url:'https://lab.example/report'},excluded),'ZTE');
  assert.equal(excludedCompanyForResult({title:'Independent RAN report',url:'https://lab.example/report',text:'Huawei is mentioned incidentally.'},excluded),'');
});

test('excluded target companies never receive targeted search queries',()=>{
  const huawei=targetCompany({name:'华为',aliases:'Huawei',website:'https://www.huawei.com'}),zte=targetCompany({name:'中兴',aliases:'ZTE',website:'https://www.zte.com.cn'}),nokia=targetCompany({name:'诺基亚',aliases:'Nokia',website:'https://www.nokia.com'});
  const config={...defaultMonitoringConfig(),broad:false,maxQueries:3,excludeCompanies:['华为','Huawei','中兴','ZTE'],excludeDomains:['huawei.com','zte.com.cn']};
  assert.equal(excludedTargetCompany(huawei,config),true);assert.equal(excludedTargetCompany(zte,config),true);assert.equal(excludedTargetCompany(nokia,config),false);
  const queries=buildScanQueries(config,{targetCompanies:[huawei,zte,nokia]},[]);
  assert.ok(queries.length);assert.ok(queries.every(query=>query.targetCompanyId===nokia.id));
});

test('monitoring policy normalizes lists and validates enabled lanes',()=>{
  const config=normalizeMonitoringConfig({broadTopics:'Wi-Fi 7\n5G RedCap\nWi-Fi 7',watchDomains:'https://example.com/path',excludeDomains:'noise.example',excludeCompanies:'华为\nHuawei\n华为',sourceTypes:['manual','expert_blog'],maxQueries:6,maxResults:3});
  assert.deepEqual(config.broadTopics,['Wi-Fi 7','5G RedCap']);
  assert.deepEqual(config.watchDomains,['example.com']);
  assert.deepEqual(config.excludeDomains,['noise.example']);
  assert.deepEqual(config.excludeCompanies,['华为','Huawei']);
  assert.throws(()=>normalizeMonitoringConfig({targeted:false,broad:false}),/至少启用一项/);
  assert.throws(()=>normalizeMonitoringConfig({maxQueries:20}),/2–12/);
  assert.throws(()=>normalizeMonitoringConfig({archiveFocused:true,archiveDirectory:'relative/folder'}),/绝对路径/);
});

test('monitoring summaries keep list metadata without loading full captured text',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scan-summary-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const stamp=new Date().toISOString(),projectId='10000000-0000-4000-8000-000000000001',text='长文正文'.repeat(20000),quote='终端接收配置并发送测量报告';
  store.saveScanItem({id:'large-scan',title:'Large technical manual',url:'https://docs.example.com/large',canonicalUrl:'https://docs.example.com/large',domain:'docs.example.com',text,sha256:'large-scan-sha',kind:'web_extract',sourceType:'manual',lane:'targeted',query:'radio manual',targetCompanyId:null,company:'Example',inScope:true,publishedDate:'2026-09-01',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,seenCount:1,status:'new',suspicious:true,evidenceQuality:{accepted:true,score:90,sourcePriority:'P0'},screening:[{projectId,patentNumber:'CN1',title:'Test patent',score:88,status:'candidate',passages:[{section:'Technical operation',similarity:91,matchedLabels:['接收配置'],excerpt:quote,charStart:120,charEnd:140}]}],patentStates:{[projectId]:{status:'reviewed',triage:{tier:'high',reason:'原文可核验',quotes:[quote]},agentAssessments:[{agentRole:'reviewer',tier:'high'}],suspicious:true,updatedAt:stamp}},triage:{tier:'high',reason:'双 Agent 通过',quotes:[quote]},agentAssessments:[{agentRole:'submitter',tier:'high',reason:'初筛通过'}]});
  const [summary]=store.scanItemSummaries(),full=store.scanItem('large-scan');
  assert.equal(summary.summaryVersion,5);assert.equal('text' in summary,false);assert.equal(summary.textPreview.length,500);assert.equal(summary.triage.reason,'双 Agent 通过');assert.equal(summary.agentAssessmentCount,1);assert.equal('agentAssessments' in summary,false);assert.equal(summary.patentStates[projectId].triage.tier,'high');assert.equal('agentAssessments' in summary.patentStates[projectId],false);assert.equal(summary.screening[0].passages[0].section,'Technical operation');assert.equal('excerpt' in summary.screening[0].passages[0],false);assert.ok(JSON.stringify(summary).length<5000);assert.equal(full.text,text);assert.equal(full.screening[0].passages[0].excerpt,quote);
});

test('old summaries recover a downgraded medium submitter result on restart',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-summary-upgrade-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  let store=new Store(directory);
  const projectId='10000000-0000-4000-8000-000000000002',stamp=new Date().toISOString();
  store.saveScanItem({id:'old-dispute',title:'技术博客',url:'https://example.com/dispute',canonicalUrl:'https://example.com/dispute',sha256:'old-dispute-sha',text:'技术正文',capturedAt:stamp,firstSeenAt:stamp,status:'new',evidenceQuality:{accepted:true},screening:[{projectId,status:'candidate',analysisLevel:'claim_features'}],patentStates:{[projectId]:{status:'reviewed',triage:{tier:'low',provider:'dual_agent',decision:'downgrade',reason:'证据不足'},agentAssessments:[{agentRole:'submitter',tier:'medium',assessedAt:stamp},{agentRole:'reviewer',tier:'low',decision:'downgrade',assessedAt:stamp}]}}});
  const old=store.scanItemSummary('old-dispute');old.summaryVersion=3;delete old.patentStates[projectId].triage.submitterTier;
  store.db.prepare('UPDATE scan_item_summaries SET body=? WHERE id=?').run(JSON.stringify(old),'old-dispute');store.close();
  store=new Store(directory);
  assert.equal(store.scanItemSummary('old-dispute').summaryVersion,5);
  assert.equal(store.scanItemSummary('old-dispute').patentStates[projectId].triage.submitterTier,'medium');
  store.close();
});

test('scanner does not start while a patent agent is running',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scanner-lock-test-')),store=new Store(directory),scanner=new Scanner(store,()=>({tavilyKey:'test-key'}),{autoStart:false,canStart:()=>false});
  t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  assert.throws(()=>scanner.start('manual'),/专利拆解或分析任务正在运行/);assert.equal(store.scanRuns().length,0);
});

test('one-company analysis only rescreens that company and directly extracts the nominated URL',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-company-scope-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=structuredClone(createDemo());project.isDemo=false;project.claimsApproved=true;store.saveProject(project);indexPatent(store,project);
  const acme=targetCompany({name:'Acme Devices',website:'https://acme.example'}),other=targetCompany({name:'Other Devices',website:'https://other.example'});store.saveScope({id:'default',targetCompanies:[acme,other]});
  const text='Acme X100 5G NR manual. 终端接收 CSI-RS 资源配置并测量 CSI-RS，然后在 PUSCH 上发送 CSI 报告。';
  const stamp=new Date().toISOString();
  for(const [company,host] of [[acme,'acme.example'],[other,'other.example']])store.saveScanItem({id:`saved-${company.id}`,title:`${company.name} X100 5G NR manual`,url:`https://docs.${host}/manual/x100`,canonicalUrl:`https://docs.${host}/manual/x100`,domain:`docs.${host}`,text,sha256:`sha-${company.id}`,kind:'web_extract',sourceType:'manual',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,status:'new',evidenceQuality:{accepted:true},screening:[],patentStates:{}});
  const examined=[],directURL='https://docs.acme.example/blog/5g-radio-design',searched=[];
  const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');assert.equal(name,'scanner_document_screening');examined.push(...data.documents.map(row=>row.title));return {items:data.documents.map(row=>({itemId:row.itemId,tier:'unrelated',reason:'技术限定未对应。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:[]}))};}});
  const searchFactory=(_key,_signal,onCall)=>({search:async query=>{searched.push(query);return [];},extract:async urls=>{onCall('extract');if(urls[0].endsWith('/missing'))return [];assert.deepEqual(urls,[directURL]);return [{url:directURL,text:`${text} 官方技术博客介绍该实现。`}]}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search-key',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());
  let run=scanner.start('single_patent',project.id,{companyScope:{mode:'existing',companyId:acme.id,sourceUrls:[directURL],openWeb:false}});
  run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.companyScope.targetCompanyId,acme.id);assert.equal(run.counts.corpusRescreened,1);assert.equal(run.calls.search,0);assert.equal(run.calls.extract,1);assert.deepEqual(searched,[]);assert.ok(examined.length>=1);assert.ok(examined.every(title=>!title.includes('Other Devices')));
  assert.deepEqual(store.scanItem(`saved-${other.id}`).patentStates,{});
  const direct=store.scanItemByURL(directURL);assert.equal(direct.company,acme.name);assert.equal(direct.origin,'user_supplied');assert.ok(direct.screening.some(row=>row.projectId===project.id));
  let exact=scanner.start('single_patent',project.id,{companyScope:{mode:'existing',companyId:acme.id,sourceUrls:[directURL],openWeb:false,onlySupplied:true}});
  exact=await waitFor(()=>{const current=store.scanRun(exact.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(exact.status,'completed');assert.equal(exact.companyScope.onlySupplied,true);assert.equal(exact.counts.corpusRescreened,1);
  let missing=scanner.start('single_patent',project.id,{companyScope:{mode:'existing',companyId:acme.id,sourceUrls:['https://docs.acme.example/missing'],onlySupplied:true}});
  missing=await waitFor(()=>{const current=store.scanRun(missing.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(missing.status,'completed');assert.equal(missing.patentResults[0].status,'partial');assert.match(missing.patentResults[0].message,/具体资料网址/);
});

test('a supplied homepage becomes a domain-scoped technical search instead of failed evidence',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-homepage-seed-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=structuredClone(createDemo());project.isDemo=false;project.claimsApproved=true;store.saveProject(project);indexPatent(store,project);
  const searched=[],seed='https://docs.acme.example',technicalURL='https://docs.acme.example/whitepaper/5g-fpga-axi.pdf';
  const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_query_plan')return {queries:[]};if(name==='scanner_document_screening')return {items:data.documents.map(row=>({itemId:row.itemId,tier:'unrelated',reason:'未形成完整技术关系链。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:[]}))};throw new Error(`unexpected ${name}`);}});
  const searchFactory=(_key,_signal,onCall)=>({search:async query=>{onCall('search');searched.push(query);return query.includes('site:docs.acme.example')?[{title:'Acme 5G FPGA AXI Technical Whitepaper',url:technicalURL,text:'Acme 5G NR baseband FPGA AXI hard core interconnect technical whitepaper and product specification.',kind:'web_extract',score:.9}]:[];},extract:async()=>{throw new Error('a homepage seed must not be directly extracted');}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search-key',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({maxQueries:2,maxResults:2});
  let run=scanner.start('single_patent',project.id,{companyScope:{mode:'new',newCompany:{name:'Vendor Collection',website:'https://portfolio.example'},sourceUrls:[seed],openWeb:true}});
  run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.counts.domainSeeds,1);assert.equal(run.counts.directUrls,0);assert.equal(run.counts.directFailures,0);assert.ok(run.events.some(event=>/官网首页转换为站内技术资料检索入口/.test(event.message)));assert.ok(searched.some(query=>query.includes('site:docs.acme.example')));assert.equal(store.scanItemByURL(seed),null);assert.equal(store.scanItemByURL(technicalURL).evidenceQuality.accepted,true);
  const company=store.scope().targetCompanies.find(item=>item.name==='Vendor Collection');
  assert.throws(()=>scanner.start('single_patent',project.id,{companyScope:{mode:'existing',companyId:company.id,sourceUrls:[seed],onlySupplied:true}}),/官网首页只能作为站内检索入口/);
  assert.throws(()=>scanner.start('single_patent',project.id,{companyScope:{mode:'new',newCompany:{name:'Different Collection',website:'https://sub.portfolio.example'}}}),/相同官网/);
});

test('new-company document can be analyzed without a search key, including a directed model check',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-new-company-document-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=structuredClone(createDemo());project.isDemo=false;project.claimsApproved=true;store.saveProject(project);
  const reviewed=[];
  const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');assert.equal(name,'scanner_document_screening');reviewed.push(...data.documents);return {items:data.documents.map(row=>({itemId:row.itemId,tier:'unrelated',reason:'人工指定资料经逐项检查后不相关。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:[]}))};}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory:()=>({search:async()=>{throw new Error('unexpected search');},extract:async()=>{throw new Error('unexpected extract');}}),modelFactory});t.after(()=>scanner.close());
  const documentText='4G LTE 产品的公开技术资料。该产品讨论无线资源管理，但没有给出所选专利的核心技术链。';
  let run=scanner.start('single_patent',project.id,{companyScope:{mode:'new',newCompany:{name:'New Radio Vendor',website:'https://vendor.example'},documentTitle:'Vendor LTE note',documentText,openWeb:false,onlySupplied:true}});
  run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.companyScope.onlySupplied,true);assert.equal(run.calls.search,0);assert.equal(run.calls.extract,0);assert.equal(reviewed.length,1);assert.equal(reviewed[0].candidatePatents[0].projectId,project.id);
  const item=store.scanItem(run.companyScope.uploadedItemId);assert.equal(item.kind,'user_upload');assert.equal(item.company,'New Radio Vendor');assert.equal(item.screening[0].method,'directed');assert.equal(store.scanItemSummary(item.id).kind,'user_upload');assert.ok(store.scope().targetCompanies.some(company=>company.name==='New Radio Vendor'));
  assert.throws(()=>scanner.start('single_patent',project.id,{companyScope:{mode:'new',newCompany:{name:'New Radio Vendor'},documentText,openWeb:false}}),/重复/);
});

test('multi-patent queue runs every patent in a separate end-to-end scope',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scanner-batch-scope-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const projects=[];
  for(let index=1;index<=5;index++){
    const project=structuredClone(createDemo());project.id=`10000000-0000-4000-8000-${String(index).padStart(12,'0')}`;project.isDemo=false;project.claimsApproved=true;project.patentNumber=`CN-BATCH-${index}`;project.title=`批量分析专利 ${index}`;store.saveProject(project);indexPatent(store,project);projects.push(project);
  }
  const text='X100 5G NR Product Manual. 终端接收包含 CSI-RS 资源配置的 RRC 配置，测量 CSI-RS 得到 CQI，并按照 CSI 请求在 PUSCH 上发送非周期性 CSI 报告。',stamp=new Date().toISOString();
  store.saveScanItem({id:'batch-scope-document',title:'X100 5G NR Product Manual',url:'https://docs.example.com/x100',canonicalUrl:'https://docs.example.com/x100',domain:'docs.example.com',text,sha256:'batch-scope-document',kind:'web_extract',sourceType:'manual',lane:'broad',query:'5G NR manual',targetCompanyId:null,company:'Example',inScope:false,publishedDate:'',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,seenCount:1,status:'new',suspicious:false,evidenceQuality:{accepted:true,score:75,sourcePriority:'P2'},screening:[],patentStates:{},triage:null});
  const screened=[];
  const modelFactory=(settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_query_plan')return {queries:[]};if(name==='scanner_document_screening'){assert.equal(data.documents.length,1);assert.equal(data.documents[0].candidatePatents.length,1);screened.push(data.documents[0].candidatePatents[0].projectId);return {items:[{itemId:data.documents[0].itemId,tier:'unrelated',reason:'当前资料不足以支持该专利。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:['继续补充资料']}]};}throw new Error(`unexpected ${name} for ${settings.provider}`);}});
  const searchFactory=()=>({search:async()=>[],extract:async()=>[]}),getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search-key',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({aiAgent:true,targeted:false,broad:true,maxQueries:2,maxResults:2,aiReviewLimit:18});
  let run=scanner.start('pending_patents_sequential',projects.map(project=>project.id));assert.equal(run.patentScope.mode,'portfolio');assert.equal(run.patentScope.count,5);assert.equal(run.patentScope.batchSize,1);assert.equal(run.patentScope.batchCount,5);assert.equal(run.patentScope.executionMode,'sequential_single_patent');assert.deepEqual(run.patentScope.projectIds,projects.map(project=>project.id));assert.ok(run.limits.model>34);
  run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});assert.equal(run.status,'completed');assert.equal(run.counts.patentsAnalyzed,5);assert.equal(run.counts.batchesCompleted,5);assert.deepEqual(new Set(screened),new Set(projects.map(project=>project.id)));
  const item=store.scanItem('batch-scope-document');for(const project of projects)assert.equal(item.patentStates[project.id].triage.tier,'unrelated');
});

test('sequential patent analysis leaves one failed patent pending and continues later patents',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scanner-patent-failure-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});const projects=[];
  for(let index=1;index<=6;index++){const project=structuredClone(createDemo());project.id=`30000000-0000-4000-8000-${String(index).padStart(12,'0')}`;project.isDemo=false;project.claimsApproved=true;project.patentNumber=`CN-CONTINUE-${index}`;project.title=`续跑测试专利 ${index}`;store.saveProject(project);indexPatent(store,project);projects.push(project);}
  const text='X100 5G NR Product Manual. 终端接收包含 CSI-RS 资源配置的 RRC 配置，测量 CSI-RS 得到 CQI，并按照 CSI 请求在 PUSCH 上发送非周期性 CSI 报告。',stamp=new Date().toISOString();store.saveScanItem({id:'patent-failure-document',title:'X100 5G NR Product Manual',url:'https://docs.example.com/x100-failure',canonicalUrl:'https://docs.example.com/x100-failure',domain:'docs.example.com',text,sha256:'patent-failure-document',kind:'web_extract',sourceType:'manual',lane:'broad',query:'5G NR manual',targetCompanyId:null,company:'Example',inScope:false,publishedDate:'',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,seenCount:1,status:'new',suspicious:false,evidenceQuality:{accepted:true,score:75,sourcePriority:'P2'},screening:[],patentStates:{},triage:null});
  const attempted=[];const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_query_plan')return {queries:[]};if(name==='scanner_document_screening'){const projectId=data.documents[0].candidatePatents[0].projectId;attempted.push(projectId);if(projectId===projects[0].id)throw new AppError('模拟该专利初筛超时',502);return {items:[{itemId:data.documents[0].itemId,tier:'unrelated',reason:'当前资料不足以支持该专利。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:['继续补充资料']}]};}throw new Error(`unexpected ${name}`);}}),searchFactory=()=>({search:async()=>[],extract:async()=>[]}),getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search-key',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({aiAgent:true,targeted:false,broad:true,maxQueries:2,maxResults:2,aiReviewLimit:18});let run=scanner.start('reanalyze_all',projects.map(project=>project.id));run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.patentScope.batchSize,1);assert.equal(run.patentScope.batchCount,6);assert.equal(run.counts.batchesCompleted,6);assert.equal(run.counts.patentsAnalyzed,5);assert.equal(run.counts.patentFailed,1);assert.deepEqual(run.patentResults.map(result=>[result.projectId,result.status]).sort(),projects.map((project,index)=>[project.id,index?'completed':'partial']).sort());assert.deepEqual(new Set(attempted),new Set(projects.map(project=>project.id)));assert.ok(run.events.some(event=>/继续下一件专利/.test(event.message)));
});

test('full reanalysis accepts and completes a 61-patent portfolio',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scanner-61-scope-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const projects=[];
  for(let index=1;index<=61;index++){
    const project=structuredClone(createDemo());project.id=`20000000-0000-4000-8000-${String(index).padStart(12,'0')}`;project.isDemo=false;project.claimsApproved=true;project.patentNumber=`CN-FULL-${String(index).padStart(3,'0')}`;project.title=`全量分析专利 ${index}`;store.saveProject(project);projects.push(project);
  }
  const planned=[],planningBatchSizes=[];
  const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_query_plan'){planningBatchSizes.push(data.patentPortfolio.length);planned.push(...data.patentPortfolio.map(item=>item.id));return {queries:[]};}throw new Error(`unexpected model call ${name}`);}});
  const searchFactory=()=>({search:async()=>[],extract:async()=>[]}),getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search-key',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({aiAgent:true,targeted:false,broad:true,maxQueries:2,maxResults:2,aiReviewLimit:18});
  let run=scanner.start('reanalyze_all_sequential',projects.map(project=>project.id));assert.equal(run.patentScope.mode,'portfolio');assert.equal(run.patentScope.count,61);assert.equal(run.patentScope.batchSize,1);assert.equal(run.patentScope.batchCount,61);assert.equal(run.patentScope.executionMode,'sequential_single_patent');assert.equal(run.patentScope.projectIds.at(-1),projects.at(-1).id);
  run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});assert.equal(run.status,'completed');assert.equal(run.counts.patentsAnalyzed,61);assert.equal(run.counts.batchesCompleted,61);assert.equal(run.patentResults.length,61);assert.ok(run.patentResults.every(result=>result.status==='completed'));assert.equal(planningBatchSizes.length,61);assert.ok(planningBatchSizes.every(size=>size===1));assert.equal(planned.length,61);assert.deepEqual(new Set(planned),new Set(projects.map(project=>project.id)));assert.equal(planned.includes(projects.at(-1).id),true);
});

test('query plan covers active targets, aliases, watched domains and broad topics',()=>{
  const company=targetCompany({name:'Acme Devices',aliases:'Acme、艾克米',website:'https://acme.example',productLines:'5G 模组',priority:'high'});
  const config={...defaultMonitoringConfig(),maxQueries:5,broadTopics:['Wi-Fi 7'],watchDomains:['expert.example']};
  const queries=buildScanQueries(config,{targetCompanies:[company]},[]);
  assert.equal(queries[0].lane,'targeted');assert.match(queries[0].query,/Acme Devices/);assert.match(queries[0].query,/艾克米/);
  assert.equal(queries.filter(row=>row.lane==='targeted').length,3);assert.equal(queries.filter(row=>row.lane==='broad').length,2);
  assert.equal(queries[0].officialDomain,'acme.example');assert.equal(queries[0].focus,'official_technical_blog');assert.match(queries[0].query,/technical article/);
  assert.ok(queries.some(row=>row.focus==='official_product_docs' && /product manual/.test(row.query)));
  assert.ok(queries.some(row=>row.query.startsWith('site:expert.example')));assert.ok(queries.some(row=>row.lane==='broad' && !row.query.startsWith('site:expert.example')));
});

test('all-company query plan gives every active vendor at least one targeted search',()=>{
  const companies=Array.from({length:15},(_,index)=>targetCompany({name:`Radio Vendor ${index+1}`,website:`https://vendor-${index+1}.example`,priority:index<6?'high':'normal'}));
  const queries=buildScanQueries({...defaultMonitoringConfig(),maxQueries:8,broad:true,targeted:true},{targetCompanies:companies},[]),targeted=queries.filter(row=>row.lane==='targeted'),broad=queries.filter(row=>row.lane==='broad');
  assert.equal(targeted.length,15);assert.equal(new Set(targeted.map(row=>row.targetCompanyId)).size,15);assert.ok(broad.length>=1 && broad.length<=2);assert.equal(queries.length,targeted.length+broad.length);
});

test('single-patent query translates claim concepts into official engineering-blog search vocabulary',()=>{
  const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://www.acme.example/network',priority:'high'}),project={...createDemo(),isDemo:false,technicalFocus:'5G NR',title:'发射信号的装置与网络设备'};
  project.claims=[{...project.claims[0],features:[{id:'feature-antenna-network',label:'幅相重分配与天线端口',text:'桥接网络处理第一信号和第二信号，调整幅度和相位并生成第三信号后输出至多个天线端口。'}]}];
  const queries=buildScanQueries({...defaultMonitoringConfig(),broad:false,maxQueries:3},{targetCompanies:[company]},[project]),blog=queries.find(row=>row.focus==='official_technical_blog');
  assert.ok(blog);assert.equal(blog.officialDomain,'acme.example');assert.match(blog.query,/hybrid coupler/);assert.match(blog.query,/antenna port/);assert.match(blog.query,/amplitude control/);assert.match(blog.query,/phase control/);assert.match(blog.query,/RF signal combining/);
});

test('data-sending patent query expands Chinese claim language into traffic and energy engineering terms',()=>{
  const company=targetCompany({name:'Samsung',website:'https://www.samsung.com/global/business/networks/',priority:'high'}),project={...createDemo(),isDemo:false,technicalFocus:'5G NR',title:'一种数据发送方法、装置及设备'};
  project.claims=[{id:'claim-data-send',number:'1',text:'数据发送方法',features:[
    {id:'feature-tti-data',label:'获取目标TTI的数据量',text:'获取在目标发送时间间隔TTI内待发送的数据的数据量'},
    {id:'feature-energy-resource',label:'确定低能耗发送策略',text:'基于数据量确定第二发送策略，能耗低且占用的时频资源大'},
    {id:'feature-power-antenna',label:'调整发射参数',text:'调整发射功率以及开启的天线数目'}
  ]}];
  const [blog]=buildScanQueries({...defaultMonitoringConfig(),broad:false,maxQueries:2},{targetCompanies:[company]},[project]);
  assert.equal(blog.focus,'official_technical_blog');assert.match(blog.query,/traffic load/);assert.match(blog.query,/time-frequency resource/);assert.match(blog.query,/energy saving/);assert.match(blog.query,/transmit power/);assert.match(blog.query,/active antenna ports/);
});

test('target evidence quality rejects social noise and unverifiable companies while retaining product documents and engineering blogs',()=>{
  const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'5G radio'});
  assert.equal(assessPublicEvidence({title:'Acme X100 launch',url:'https://facebook.com/acme/post',text:'Acme X100 product launch',score:.9},{lane:'targeted',targetCompany:company}).accepted,false);
  assert.equal(assessPublicEvidence({title:'Unrelated phone podcast',url:'https://news.example/podcast',text:'A generic consumer phone discussion.',score:.8},{lane:'targeted',targetCompany:company}).accepted,false);
  const official=assessPublicEvidence({title:'X100 5G NR Product Data Sheet',url:'https://docs.acme.example/x100.pdf',text:'Acme Devices X100 model technical specification for 5G NR radio architecture.',score:.8},{lane:'targeted',targetCompany:company});
  assert.equal(official.accepted,true);assert.equal(official.official,true);assert.ok(official.score>=70);
  const officialBlog=assessPublicEvidence({title:'How Massive MIMO controls antenna amplitude and phase',url:'https://acme.example/en/blog/massive-mimo-antenna-control',text:'Acme Devices engineering article about 5G radio chains, beamforming and independent antenna signal control.',score:.8},{lane:'targeted',targetCompany:company});
  assert.equal(officialBlog.accepted,true);assert.equal(officialBlog.official,true);assert.equal(officialBlog.sourceType,'expert_blog');assert.equal(officialBlog.sourcePriority,'P0');
  const researchBlog=assessPublicEvidence({title:'Full Duplex Communication with Practical Self-Interference Cancellation',url:'https://research.acme.example/tech-blog/full-duplex-cancellation',text:'A 5G NR radio prototype uses antenna, RF and digital cancellation.',score:.8},{lane:'targeted',targetCompany:{...company,website:'https://www.acme.example/network'}});
  assert.equal(researchBlog.accepted,true);assert.equal(researchBlog.sourceType,'expert_blog');
  const samsungEnergy=assessPublicEvidence({title:'BLOG | Samsung Research',url:'https://research.samsung.com/blog/Energy-Saving-for-6G-Network-Part-I',text:'Samsung Research explains 6G energy saving with traffic-aware scheduling, time, frequency, spatial and power adaptation, including active transmit antenna ports.',score:.8},{lane:'targeted',targetCompany:targetCompany({name:'Samsung',website:'https://www.samsung.com/global/business/networks/'})});
  assert.equal(samsungEnergy.accepted,true);assert.equal(samsungEnergy.official,true);assert.equal(samsungEnergy.sourceType,'expert_blog');assert.equal(samsungEnergy.sourcePriority,'P0');
  assert.equal(assessPublicEvidence({title:'Butterfly monitoring with AI and 5G networks',url:'https://acme.example/news/butterflies',text:'Acme Devices supports an environmental project that uses AI over a 5G network.'},{lane:'targeted',targetCompany:company}).accepted,false);
  const blog=assessPublicEvidence({title:'Engineering blog: Acme X100 5G teardown',url:'https://expert.example/blog/acme-x100',text:'Independent 5G NR reverse engineering measurements for the Acme X100 model.',score:.7},{lane:'targeted',targetCompany:company});
  assert.equal(blog.accepted,true);assert.equal(blog.sourceType,'teardown');
  assert.equal(assessPublicEvidence({title:'Acme Wi-Fi 7 router manual',url:'https://docs.acme.example/wifi7.pdf',text:'Acme Devices Wi-Fi 7 router user manual and specification.',score:.95},{lane:'targeted',targetCompany:company}).accepted,true);
  assert.equal(assessPublicEvidence({title:'Acme L200 LTE product manual',url:'https://docs.acme.example/l200.pdf',text:'Acme Devices L200 4G LTE modem technical specification.',score:.95},{lane:'targeted',targetCompany:company}).accepted,true);
  assert.equal(assessPublicEvidence({title:'Acme wireless products',url:'https://acme.example/',text:'Acme Devices wireless communication product homepage with 4G and 5G links.',score:.95},{lane:'targeted',targetCompany:company}).accepted,false);
  assert.equal(assessPublicEvidence({title:'Acme wireless products',url:'https://acme.example/?utm_source=search',text:'Acme Devices wireless communication product homepage with 4G and 5G links.',score:.95},{lane:'targeted',targetCompany:company}).accepted,false);
  assert.equal(assessPublicEvidence({title:'Bilderstrecken Alphabetische Liste',url:'https://winfuture.de/bilder/',text:'Older gallery index mentioning Acme Devices and 5G among hundreds of unrelated consumer-news links.'},{lane:'targeted',targetCompany:company}).accepted,false);
  assert.equal(assessPublicEvidence({title:'Telecom industry news and analysis',url:'https://news.example/',text:'News homepage covering 5G, cloud, AI and finance. Download our whitepaper.'},{lane:'broad'}).accepted,false);
});

test('quality migration restores an official technical blog to pending Agent review',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-quality-migration-')),store=new Store(directory),project={...createDemo(),isDemo:false,claimsApproved:true,patentNumber:'CN115866724B',title:'一种数据发送方法、装置及设备'};
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});store.saveProject(project);indexPatent(store,project);
  const company=targetCompany({name:'Samsung',website:'https://www.samsung.com/global/business/networks/'});store.saveScope({id:'default',targetCompanies:[company]});const feature=project.claims[0].features[0],stamp=new Date().toISOString();
  store.saveScanItem({id:'samsung-energy-blog',title:'BLOG | Samsung Research',url:'https://research.samsung.com/blog/Energy-Saving-for-6G-Network-Part-I',canonicalUrl:'https://research.samsung.com/blog/Energy-Saving-for-6G-Network-Part-I',domain:'research.samsung.com',text:'Samsung Research 6G energy saving uses traffic-aware scheduling, time, frequency, spatial and power adaptation, including active transmit antenna ports.',kind:'web_extract',sha256:'energy-blog',sourceType:'technical_media',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,relevanceScore:.8,evidenceQuality:{accepted:false,score:0},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:55,matchedFeatures:1,totalFeatures:5,matchedFeatureIds:[feature.id],signals:[feature.label],status:'candidate',analysisLevel:'feature'}],patentStates:{[project.id]:{status:'reviewed',triage:{tier:'low'},agentAssessments:[{agentRole:'submitter',tier:'low'}],suspicious:false}},triage:{tier:'low'},suspicious:false,status:'new',seenCount:1,firstSeenAt:stamp,lastSeenAt:stamp,capturedAt:stamp,updatedAt:stamp});
  const scanner=new Scanner(store,()=>({}),{autoStart:false});t.after(()=>scanner.close());const item=store.scanItem('samsung-energy-blog');
  assert.equal(item.evidenceQuality.accepted,true);assert.equal(item.evidenceQuality.policyVersion,2);assert.equal(item.sourceType,'expert_blog');assert.equal(item.patentStates[project.id].status,'new');assert.equal(item.patentStates[project.id].triage,null);assert.equal(scanner.pendingReviewItems().length,1);
  let fullItemLoads=0;const scanItem=store.scanItem.bind(store);store.scanItem=(...args)=>{fullItemLoads++;return scanItem(...args);};
  const restarted=new Scanner(store,()=>({}),{autoStart:false});restarted.close();assert.equal(fullItemLoads,0);
});

test('scanner stores classified findings and deduplicates later runs',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scanner-test-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-SCAN-001'};store.saveProject(project);indexPatent(store,project);
  const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'5G 模组',priority:'high'});
  store.saveScope({id:'default',targetCompanies:[company]});
  const calls=[];
  const searchFactory=()=>({search:async(query,options)=>{calls.push({query,options});return query.includes('Acme Devices')?
    [{title:'Acme X1 5G NR Product Manual',url:'https://docs.acme.example/x1?utm_source=scan',text:'Acme X1 product manual describes a 5G NR terminal receiving RRC configuration with CSI-RS resources and reporting CQI.',score:.9,publishedDate:'2026-09-01'}]:
    [{title:'Independent 5G engineering blog analysis',url:'https://expert.example/blog/x1#section',text:'Engineering blog analysis explains a 5G NR terminal receiving RRC configuration with CSI-RS resources and reporting CQI.',score:.7,publishedDate:'2026-09-02'}];}});
  const scanner=new Scanner(store,()=>({tavilyKey:'test-key'}),{autoStart:false,searchFactory});
  t.after(()=>scanner.close());
  const archiveDirectory=join(directory,'chosen-archive');
  scanner.saveConfig({aiAgent:false,archiveFocused:true,archiveDirectory,maxQueries:3,maxResults:2,broadTopics:['wireless modem'],watchDomains:[],sourceTypes:['official_document','expert_blog']});
  let run=scanner.start('manual');run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(store.scanItems().length,2);assert.equal(run.counts.new,2);assert.equal(run.counts.newClues,2);assert.equal(run.counts.historicalClues,0);
  assert.ok(store.scanItems().some(item=>item.sourceType==='official_document' && item.targetCompanyId===company.id));
  assert.ok(store.scanItems().some(item=>item.sourceType==='expert_blog'));
  assert.ok(store.scanItems().every(item=>item.archive?.rootPath===archiveDirectory));assert.ok(existsSync(join(archiveDirectory,'catalog.json')));
  const catalog=JSON.parse(readFileSync(join(archiveDirectory,'catalog.json'),'utf8'));assert.equal(catalog.documents.length,2);const firstCopy=join(archiveDirectory,catalog.documents[0].copies[0].directory);
  assert.ok(existsSync(join(firstCopy,'content.txt')));assert.ok(existsSync(join(firstCopy,'00-疑似侵权线索说明.md')));assert.ok(existsSync(join(firstCopy,'01-疑似相关原文.txt')));assert.ok(existsSync(join(firstCopy,'02-原始链接.txt')));assert.ok(existsSync(join(archiveDirectory,'00-打开这里-归档总览.md')));
  assert.match(readFileSync(join(firstCopy,'00-疑似侵权线索说明.md'),'utf8'),/原始链接/);assert.match(readFileSync(join(archiveDirectory,'00-打开这里-归档总览.md'),'utf8'),/从这里开始阅读/);
  assert.equal(canonicalURL('https://EXAMPLE.com/a/?utm_source=x#part'),'https://example.com/a');
  assert.equal(classifyPublicSource({title:'Blog analysis',url:'https://notacme.example/post'},company),'expert_blog');
  assert.ok(calls.every(call=>call.options.timeRange===undefined && call.options.maxResults===2));
  let repeated=scanner.start('manual');repeated=await waitFor(()=>{const current=store.scanRun(repeated.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(repeated.status,'completed');assert.equal(store.scanItems().length,2);assert.ok(repeated.counts.duplicate>=2);assert.equal(repeated.counts.newClues,0);assert.equal(repeated.counts.historicalClues,2);
});

test('AI scanner plans queries, extracts a snapshot and stores only verified suspicious evidence',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-ai-scanner-test-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-TEST-001'};store.saveProject(project);indexPatent(store,project);
  for(let index=2;index<=7;index++){const candidate={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:`CN-TEST-00${index}`,title:`无线通信候选专利 ${index}`};store.saveProject(candidate);indexPatent(store,candidate);}
  const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'5G 终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});
  const quote='X100 terminal receives RRC configuration including CSI-RS resource parameters and measures CSI-RS to obtain CQI.';let selectedProjectId='';
  const modelFactory=(settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{
    onCall('model');
    if(name==='scanner_query_plan')return {queries:[{query:'Acme Devices X100 CSI-RS product manual',lane:'targeted',targetCompanyId:company.id,rationale:'定位具体型号手册'}]};
    if(name==='scanner_document_screening'){assert.ok(data.documents.every(document=>document.candidatePatents.length===1));selectedProjectId=project.id;return {items:data.documents.map(document=>document.candidatePatents[0].projectId===project.id?{itemId:document.itemId,tier:'high',reason:'DeepSeek 提交：具体型号资料逐字披露 CSI-RS 配置和测量流程。',productName:'5G terminal',model:'X100',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['核对销售版本与发布日期']}:{itemId:document.itemId,tier:'unrelated',reason:'已独立核对本专利，未找到对应技术关系。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:[]})};}
    assert.equal(settings.provider,'deepseek');return {items:data.documents.map(document=>({itemId:document.itemId,decision:'approve',tier:'high',reason:'DeepSeek 复核角色使用独立请求核验原文、型号、引文和候选专利后同意提交。',productName:'5G terminal',model:'X100',version:'',patentProjectIds:[document.screeningProposal.patentProjectIds[0]],quotes:[quote],gaps:['人工核对销售版本与发布日期']}))};
  }});
  const searchFactory=(_key,_signal,onCall)=>({
    search:async()=>{onCall('search');return [{title:'Acme X100 Product Manual',url:'https://docs.acme.example/x100?utm_source=test',text:'short public search excerpt for the Acme X100 terminal and CSI-RS functionality.',kind:'search_excerpt',score:.98,publishedDate:'2026-09-01'}];},
    extract:async urls=>{onCall('extract');return urls.map(url=>({url,text:`Acme X100 Product Manual. ${quote} Public technical document.`,kind:'web_extract'}));}
  });
  const getSettings=provider=>provider==='deepseek'?{tavilyKey:'test-search',apiKey:'deepseek-key',model:'deepseek-test',provider:'deepseek',apiStyle:'chat'}:{tavilyKey:'test-search',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'deepseek'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory}),archiveDirectory=join(directory,'readable-archive');
  t.after(()=>scanner.close());scanner.saveConfig({targeted:true,broad:false,maxQueries:2,maxResults:2,sourceTypes:['official_document','manual'],aiReviewLimit:5,archiveFocused:true,archiveDirectory});
  let run=scanner.start('manual');run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.calls.model,4);assert.equal(run.calls.submitter,3);assert.equal(run.calls.reviewer,1);assert.ok(run.calls.extract>=1);assert.equal(run.counts.suspicious,1);assert.equal(run.counts.approved,1);assert.equal(run.counts.screened,7);
  const [item]=store.scanItems();assert.equal(item.kind,'web_extract');assert.equal(item.suspicious,true);assert.equal(item.triage.tier,'high');assert.equal(item.triage.provider,'dual_agent');assert.equal(item.triage.decision,'approve');assert.equal(item.agentAssessments.length,8);assert.deepEqual(item.triage.quotes,[quote]);assert.deepEqual(item.triage.patentProjectIds,[selectedProjectId]);assert.match(item.text,/X100 terminal receives RRC/);assert.match(item.url,/docs\.acme\.example/);
  const archiveCatalog=JSON.parse(readFileSync(join(archiveDirectory,'catalog.json'),'utf8')),selectedCopy=archiveCatalog.documents[0].copies.find(copy=>copy.projectId===project.id),readable=readFileSync(join(archiveDirectory,selectedCopy.directory,'00-疑似侵权线索说明.md'),'utf8');assert.match(readable,/双 Agent 通过/);assert.match(readable,/X100 terminal receives RRC/);assert.match(readable,/https:\/\/docs\.acme\.example/);
  const [evidence]=store.evidenceCases();assert.equal(evidence.scanItemId,item.id);assert.equal(evidence.snapshots[0].text,item.text);assert.equal(evidence.consensus.provider,'dual_agent');assert.equal(evidence.humanReview.status,'pending');assert.equal(evidence.assessments.length,9);assert.equal(evidence.assessments.filter(row=>row.provider==='deepseek').length,8);assert.equal(evidence.assessments.filter(row=>row.agentRole==='reviewer').length,1);assert.equal(evidence.assessments.filter(row=>row.agentRole==='gate').length,1);
});

test('single-patent scan searches the web and exposes only the selected patent to both Agents',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'single-patent-scan-test-')),store=new Store(directory),selected={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-SELECTED-001',title:'选中的功率控制专利'},other={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-OTHER-002',title:'不应进入本轮的专利'};
  store.saveProject(selected);store.saveProject(other);indexPatent(store,selected);indexPatent(store,other);const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'无线终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});const otherFeature=other.claims[0].features[0],stamp=new Date().toISOString();store.saveScanItem({id:'existing-single-scope-item',title:'Earlier Acme X900 record',url:'https://docs.acme.example/x900',canonicalUrl:'https://docs.acme.example/x900',domain:'docs.acme.example',text:'Earlier content about Acme X900 5G CSI-RS.',kind:'web_extract',sha256:'old-hash',sourceType:'official_document',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,publishedDate:'2026-09-17',relevanceScore:.8,evidenceQuality:{accepted:true,score:80},screening:[{projectId:other.id,patentNumber:other.patentNumber,title:other.title,score:70,matchedFeatures:1,totalFeatures:10,matchedFeatureIds:[otherFeature.id],signals:[otherFeature.label],status:'candidate',analysisLevel:'feature'}],triage:null,agentAssessments:[],suspicious:false,status:'ignored',seenCount:1,firstSeenAt:stamp,lastSeenAt:stamp,capturedAt:stamp,updatedAt:stamp});
  const quote='Acme X900 terminal receives RRC configuration including CSI-RS resources and reports CQI.';let planPortfolio=[],submittedPatentIds=[],reviewedPatentIds=[];
  const modelFactory=(settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_query_plan'){planPortfolio=data.patentPortfolio;return {queries:[{query:'Acme Devices X900 CSI-RS technical manual',lane:'targeted',targetCompanyId:company.id,rationale:'针对选中专利检索'}]};}if(name==='scanner_document_screening'){submittedPatentIds=data.documents.flatMap(document=>document.candidatePatents.map(patent=>patent.projectId));return {items:data.documents.map(document=>({itemId:document.itemId,tier:'high',reason:'原文披露选中专利的候选特征。',productName:'terminal',model:'X900',version:'',patentProjectIds:[selected.id],quotes:[quote],gaps:['核对版本']}))};}reviewedPatentIds=data.documents.flatMap(document=>document.candidatePatents.map(patent=>patent.projectId));return {items:data.documents.map(document=>({itemId:document.itemId,decision:'approve',tier:'high',reason:'复核同意。',productName:'terminal',model:'X900',version:'',patentProjectIds:[selected.id],quotes:[quote],gaps:['人工核对销售时间']}))};}});
  const searchFactory=(_key,_signal,onCall)=>({search:async()=>{onCall('search');return [{title:'Acme X900 5G Product Manual',url:'https://docs.acme.example/x900',text:`Public technical document. ${quote}`,kind:'web_extract',score:.98,publishedDate:'2026-09-18'}];}}),getSettings=provider=>provider?{tavilyKey:'search',apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});scanner.saveConfig({targeted:true,broad:false,maxQueries:2,maxResults:2,sourceTypes:['official_document','manual'],aiReviewLimit:5});
  let run=scanner.start('single_patent',selected.id);run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.patentScope.mode,'single');assert.equal(run.patentScope.projectId,selected.id);assert.deepEqual(planPortfolio.map(project=>project.id),[selected.id]);assert.deepEqual([...new Set(submittedPatentIds)],[selected.id]);assert.deepEqual([...new Set(reviewedPatentIds)],[selected.id]);
  const [item]=store.scanItems();assert.deepEqual(new Set(item.screening.map(row=>row.projectId)),new Set([selected.id,other.id]));assert.deepEqual(item.triage.patentProjectIds,[selected.id]);assert.equal(item.suspicious,true);assert.equal(item.status,'ignored');assert.equal(item.patentStates[selected.id].status,'reviewed');assert.equal(item.patentStates[selected.id].suspicious,true);assert.equal(run.counts.corpusRescreened,1);assert.equal(run.counts.corpusMatched,1);assert.equal(run.counts.newClues,0);assert.equal(run.counts.historicalClues,1);assert.deepEqual(run.evaluation.clueSources,{new:0,historical:1});
});

test('pending review completes old matched clues without calling search',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-pending-review-test-')),store=new Store(directory),project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-PENDING-001'};
  store.saveProject(project);indexPatent(store,project);const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'无线终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});const feature=project.claims[0].features[0],quote='X300 terminal receives CSI-RS configuration and measures the configured reference signal.';
  const submittedAt=new Date().toISOString(),priorSubmitter={agentRole:'submitter',stage:'screening',provider:'deepseek',modelName:'deepseek-model',tier:'high',reason:'具体型号资料披露候选特征。',productName:'terminal',model:'X300',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['核对销售版本'],assessedAt:submittedAt};
  const item={id:'pending-item',title:'Acme X300 technical manual',url:'https://docs.acme.example/x300',canonicalUrl:'https://docs.acme.example/x300',domain:'docs.acme.example',text:`Public product manual. ${quote}`,kind:'web_extract',sha256:'pending-hash',sourceType:'manual',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,publishedDate:'2026-09-01',relevanceScore:.9,evidenceQuality:{accepted:true,score:90},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:88,matchedFeatures:1,totalFeatures:project.claims.flatMap(claim=>claim.features).length,matchedFeatureIds:[feature.id],signals:[feature.label],status:'candidate',analysisLevel:'feature'}],triage:priorSubmitter,agentAssessments:[priorSubmitter],suspicious:false,status:'new',seenCount:1,firstSeenAt:submittedAt,lastSeenAt:submittedAt,capturedAt:submittedAt,updatedAt:submittedAt};store.saveScanItem(item);
  const modelFactory=(settings,_signal,onCall)=>({json:async(_task,data,_schema,name,options)=>{onCall('model');assert.equal(name,'scanner_document_verification');assert.deepEqual(options,{thinking:'enabled',reasoningEffort:'low',maxTokens:4096,timeoutMs:120000});assert.equal(data.documents.length,1);assert.ok(data.documents[0].text.length<=7000);return {items:[{itemId:data.documents[0].itemId,decision:'approve',tier:'high',reason:'原文、型号和候选特征可以逐字核验。',productName:'terminal',model:'X300',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['人工复核销售时间']}]};}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  assert.equal(scanner.pendingReviewItems().length,1);let run=scanner.startPendingReview();run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.calls.search,0);assert.equal(run.calls.extract,0);assert.equal(run.calls.submitter,0);assert.equal(run.calls.reviewer,1);assert.equal(run.counts.screened,0);assert.equal(run.counts.submitterReused,1);assert.equal(run.counts.verified,1);
  const reviewed=store.scanItem(item.id);assert.deepEqual(reviewed.agentAssessments.map(row=>row.agentRole),['submitter','reviewer']);assert.equal(reviewed.triage.provider,'dual_agent');assert.equal(reviewed.suspicious,true);assert.equal(scanner.pendingReviewItems().length,0);
});

test('pending review retries a failed five-item submitter batch individually and continues',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-submit-retry-test-')),store=new Store(directory),project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-SUBMIT-RETRY'};
  store.saveProject(project);indexPatent(store,project);const feature=project.claims[0].features[0],stamp=new Date().toISOString(),items=[];
  for(let index=1;index<=6;index++){
    const item={id:`submit-item-${index}`,title:`X600 5G NR Product Manual ${index}`,url:`https://docs.example.com/x600-${index}`,canonicalUrl:`https://docs.example.com/x600-${index}`,domain:'docs.example.com',text:'X600 5G terminal receives CSI-RS configuration and reports channel measurements.',kind:'web_extract',sha256:`submit-hash-${index}`,sourceType:'manual',lane:'broad',query:'X600 manual',targetCompanyId:null,company:'Example',inScope:false,publishedDate:'',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,seenCount:1,status:'new',suspicious:false,evidenceQuality:{accepted:true,score:80,sourcePriority:'P2'},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:88,matchedFeatures:1,totalFeatures:1,matchedFeatureIds:[feature.id],signals:[feature.label],status:'candidate',analysisLevel:'feature'}],patentStates:{},triage:null,agentAssessments:[]};store.saveScanItem(item);items.push(item);
  }
  const attempts=[];const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');assert.equal(name,'scanner_document_screening');const ids=data.documents.map(document=>document.itemId);attempts.push(ids);if(ids.length===5 || ids[0]==='submit-item-1')throw new AppError('模拟初筛接口超时',502);return {items:data.documents.map(document=>({itemId:document.itemId,tier:'unrelated',reason:'当前资料不足。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:['继续补充资料']}))};}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  assert.equal(store.scanItems().length,6);assert.equal(scanner.pendingReviewItems().length,6);let run=scanner.startPendingReview();run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(attempts[0].length,5);assert.equal(run.counts.submitterFailed,1);assert.equal(run.counts.screened,5);assert.equal(run.counts.reviewerFailed,0);assert.equal(scanner.pendingReviewItems().length,1);assert.equal(scanner.pendingReviewItems()[0].id,'submit-item-1');assert.ok(run.events.some(event=>/降级为逐条重试/.test(event.message)));assert.ok(run.events.some(event=>/保留为待补审/.test(event.message)));
});

test('explicit all-pending review processes beyond the per-batch document limit without search',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-review-all-pending-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true,patentNumber:'CN-ALL-PENDING'};store.saveProject(project);
  for(let index=0;index<21;index++){
    const url=`https://docs.example.com/review-${index}`,stamp=new Date(Date.now()-index*1000).toISOString();
    store.saveScanItem({id:`all-review-${index}`,title:`X100 5G NR Product Manual ${index}`,url,canonicalUrl:url,domain:'docs.example.com',text:'X100 5G NR terminal product manual. The terminal configures CSI-RS resources and reports channel quality.',sha256:`all-review-hash-${index}`,kind:'web_extract',sourceType:'manual',lane:'broad',company:'Example',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,status:index===20?'promoted':'new',evidenceQuality:{accepted:true,score:80},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:80-index,status:'candidate',analysisLevel:'feature'}],patentStates:{},triage:null,agentAssessments:[]});
  }
  const examined=[],modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');assert.equal(name,'scanner_document_screening');examined.push(...data.documents.map(document=>document.itemId));return {items:data.documents.map(document=>({itemId:document.itemId,tier:'unrelated',reason:'原文未披露完整技术关系。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:[]}))};}}),getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({aiReviewLimit:5});
  assert.equal(scanner.pendingReviewItems().length,20);
  let run=scanner.startPendingReview({mode:'all'});assert.equal(run.pendingCount,20);
  run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.counts.screened,20);assert.equal(run.counts.pendingRemaining,0);assert.equal(run.calls.search,0);assert.equal(run.calls.extract,0);assert.equal(scanner.pendingReviewItems().length,0);assert.equal(new Set(examined).size,20);
  assert.equal(store.scanItem('all-review-20').triage,null);
});

test('next pending-review batch prioritizes untried clues over an earlier failure',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-review-fair-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true,patentNumber:'CN-FAIR-REVIEW'};store.saveProject(project);
  for(let index=0;index<7;index++){
    const url=`https://docs.example.com/fair-${index}`,stamp=new Date(Date.now()-index*1000).toISOString();
    store.saveScanItem({id:`fair-${index}`,title:`X100 5G NR Product Manual ${index}`,url,canonicalUrl:url,domain:'docs.example.com',text:'X100 5G NR terminal product manual. The terminal configures CSI-RS resources and reports channel quality.',sha256:`fair-hash-${index}`,kind:'web_extract',sourceType:'manual',lane:'broad',company:'Example',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,status:'new',evidenceQuality:{accepted:true,score:80},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:90-index,status:'candidate',analysisLevel:'feature'}],patentStates:{},triage:null,agentAssessments:[]});
  }
  const seen=[],modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');assert.equal(name,'scanner_document_screening');seen.push(...data.documents.map(document=>document.itemId));if(data.documents.some(document=>document.itemId==='fair-0'))throw new AppError('模拟模型故障',502);return {items:data.documents.map(document=>({itemId:document.itemId,tier:'unrelated',reason:'技术限定不匹配。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:[]}))};}}),getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({aiReviewLimit:5});
  let run=scanner.startPendingReview();run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});assert.equal(run.counts.submitterFailed,1);assert.equal(run.counts.pendingRemaining,3);
  seen.length=0;run=scanner.startPendingReview();assert.equal(run.pendingCount,3);run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.ok(seen.includes('fair-5'));assert.ok(seen.includes('fair-6'));assert.equal(run.counts.pendingRemaining,1);
});

test('pending review individually examines all 53 patent matches and never invents unrelated verdicts for unexamined patents',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-review-many-matches-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const projects=[];
  for(let index=1;index<=53;index++){const project={...createDemo(),id:`40000000-0000-4000-8000-${String(index).padStart(12,'0')}`,isDemo:false,claimsApproved:true,patentNumber:`CN-MANY-${index}`};store.saveProject(project);projects.push(project);}
  const quote='The X100 terminal measures the configured CSI-RS resource and reports channel quality.',company=targetCompany({name:'Example Networks',website:'https://example.com',productLines:'5G NR terminal'});store.saveScope({id:'default',targetCompanies:[company]});
  const stamp=new Date().toISOString(),item={id:'many-patents-one-document',title:'Example Networks X100 5G NR Product Manual',url:'https://example.com/x100/5g-product-manual.pdf',canonicalUrl:'https://example.com/x100/5g-product-manual.pdf',domain:'example.com',text:`Example Networks X100 5G NR terminal product manual. ${quote}`,sha256:'many-patents',sourceType:'manual',lane:'targeted',targetCompanyId:company.id,company:company.name,kind:'web_extract',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,status:'new',evidenceQuality:{accepted:true,score:90,sourcePriority:'P1'},screening:projects.map((project,index)=>({projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:100-index,status:'candidate',analysisLevel:'feature',matchedFeatureIds:[project.claims[0].features[0].id],passages:[]})),patentStates:{},triage:null,agentAssessments:[]};
  store.saveScanItem(item);const examined=[],reviewed=[],modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{
    onCall('model');assert.ok(data.documents.every(document=>document.candidatePatents.length===1));
    if(name==='scanner_document_screening'){examined.push(...data.documents.map(document=>document.candidatePatents[0].projectId));return {items:data.documents.map(document=>({itemId:document.itemId,tier:document.candidatePatents[0].projectId===projects.at(-1).id?'medium':'unrelated',reason:'逐件核对了技术关系。',productName:'',model:'',version:'',patentProjectIds:document.candidatePatents[0].projectId===projects.at(-1).id?[projects.at(-1).id]:[],quotes:document.candidatePatents[0].projectId===projects.at(-1).id?[quote]:[],gaps:[]}))};}
    reviewed.push(...data.documents.map(document=>document.candidatePatents[0].projectId));return {items:data.documents.map(document=>({itemId:document.itemId,decision:'approve',tier:'medium',reason:'独立复核了技术描述。',productName:'',model:'',version:'',patentProjectIds:[projects.at(-1).id],quotes:[quote],gaps:[]}))};
  }});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>scanner.close());
  let run=scanner.startPendingReview();run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.counts.screened,53);assert.equal(run.counts.verified,1);assert.deepEqual(new Set(examined),new Set(projects.map(project=>project.id)));assert.deepEqual(reviewed,[projects.at(-1).id]);
  const saved=store.scanItem(item.id);assert.equal(saved.patentStates[projects.at(-1).id].triage.tier,'medium');assert.equal(saved.patentStates[projects[8].id].triage.tier,'unrelated');assert.equal(scanner.pendingReviewItems().length,0);
});

test('legacy unsubmitted patent verdicts are restored to pending without erasing earlier evidence',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-legacy-unexamined-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true};store.saveProject(project);const stamp=new Date().toISOString(),prior={tier:'unrelated',agentRole:'submitter',reason:'本轮初筛没有在检索到的正文片段中找到可支持该专利的具体技术引文。',patentProjectIds:[],assessedAt:stamp};
  const item={id:'legacy-unexamined',title:'5G X100 technical manual',url:'https://example.com/legacy',canonicalUrl:'https://example.com/legacy',domain:'example.com',text:'5G NR X100 terminal configures CSI-RS and reports measurements.',sha256:'legacy-unexamined',kind:'web_extract',lane:'broad',sourceType:'manual',company:'Example',capturedAt:stamp,firstSeenAt:stamp,lastSeenAt:stamp,status:'new',evidenceQuality:{accepted:true,score:90,sourcePriority:'P1'},screening:[{projectId:project.id,patentNumber:'CN-L',title:project.title,score:75,status:'candidate',analysisLevel:'feature'}],patentStates:{[project.id]:{status:'reviewed',triage:prior,agentAssessments:[prior],suspicious:false}},triage:prior,agentAssessments:[prior]};store.saveScanItem(item);
  const scanner=new Scanner(store,()=>({}),{autoStart:false});t.after(()=>scanner.close());assert.equal(scanner.repairedUnexamined,1);
  const restored=store.scanItem(item.id);assert.equal(restored.patentStates[project.id].triage,null);assert.equal(restored.patentStates[project.id].status,'new');assert.equal(restored.patentStates[project.id].agentAssessments.length,1);assert.equal(scanner.pendingReviewItems().length,1);assert.equal(store.scanItemSummary(item.id).patentStates[project.id].needsAgentReview,true);
});

test('one reviewer failure is skipped while every remaining clue continues',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-review-isolation-test-')),store=new Store(directory),project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-ISOLATE-001'};
  store.saveProject(project);indexPatent(store,project);const company=targetCompany({name:'Acme',aliases:'Acme Networks',website:'https://docs.example',productLines:'X500 wireless terminal',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});const feature=project.claims[0].features[0],quote='X500 terminal receives CSI-RS configuration and reports channel measurements.',submittedAt=new Date().toISOString();
  const makeItem=(itemId,title,url)=>{const submitter={agentRole:'submitter',stage:'screening',provider:'deepseek',modelName:'deepseek-model',tier:'high',reason:'具体型号资料披露候选特征。',productName:'terminal',model:'X500',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['核对销售版本'],assessedAt:submittedAt};return {id:itemId,title,url,canonicalUrl:url,domain:'docs.example',text:`Acme 5G public product manual. ${quote}`,kind:'web_extract',sha256:`hash-${itemId}`,sourceType:'manual',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,publishedDate:'2026-09-01',relevanceScore:.9,evidenceQuality:{accepted:true,score:90},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:88,matchedFeatures:1,totalFeatures:1,matchedFeatureIds:[feature.id],signals:[feature.label],status:'candidate',analysisLevel:'feature'}],triage:submitter,agentAssessments:[submitter],suspicious:false,status:'new',seenCount:1,firstSeenAt:submittedAt,lastSeenAt:submittedAt,capturedAt:submittedAt,updatedAt:submittedAt};};
  store.saveScanItem(makeItem('skip-item','Acme X500 5G Product Manual one','https://docs.example/skip'));store.saveScanItem(makeItem('continue-item','Acme X500 5G Product Manual two','https://docs.example/continue'));
  const attempted=[];const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data)=>{onCall('model');const itemId=data.documents[0].itemId;attempted.push(itemId);if(itemId==='skip-item')throw new AppError('模拟单条接口超时',502);return {items:[{itemId,decision:'approve',tier:'high',reason:'独立复核通过。',productName:'terminal',model:'X500',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['人工核对版本']}]};}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  let run=scanner.startPendingReview();run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.deepEqual(new Set(attempted),new Set(['skip-item','continue-item']));assert.equal(run.calls.reviewer,2);assert.equal(run.counts.reviewerFailed,1);assert.equal(run.counts.verified,1);assert.equal(run.failures.length,1);assert.equal(run.failures[0].itemId,'skip-item');assert.ok(run.events.some(event=>/已跳过本条/.test(event.message)));
  assert.equal(store.scanItem('continue-item').suspicious,true);assert.equal(store.scanItem('skip-item').suspicious,false);assert.equal(scanner.pendingReviewItems().length,1);
});

test('reviewer rejection creates a pending human-review entry without marking the clue approved',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-dual-agent-reject-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-GATE-001'};store.saveProject(project);indexPatent(store,project);
  const company=targetCompany({name:'Gate Devices',aliases:'Gate',website:'https://gate.example',productLines:'终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});
  const quote='Gate X2 measures CSI-RS and reports CQI for link adaptation.';
  const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{
    onCall('model');
    if(name==='scanner_query_plan')return {queries:[{query:'Gate Devices X2 product manual',lane:'targeted',targetCompanyId:company.id,rationale:'测试门禁'}]};
    if(name==='scanner_document_screening')return {items:data.documents.map(document=>({itemId:document.itemId,tier:'medium',reason:'初筛提交该候选。',productName:'terminal',model:'X2',version:'',patentProjectIds:[document.candidatePatents[0].projectId],quotes:[quote],gaps:['核对版本']}))};
    return {items:data.documents.map(document=>({itemId:document.itemId,decision:'reject',tier:'low',reason:'型号上下文不足，拒绝提交。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:['补充官方型号资料']}))};
  }});
  const searchFactory=(_key,_signal,onCall)=>({search:async()=>{onCall('search');return [{title:'Gate X2 Manual',url:'https://docs.gate.example/x2',text:`Public technical manual. ${quote}`,kind:'web_extract',score:.95,publishedDate:'2026-09-01'}];}});
  const getSettings=provider=>provider==='deepseek'?{tavilyKey:'search',apiKey:'deepseek-key',model:'deepseek-test',provider:'deepseek',apiStyle:'chat'}:{tavilyKey:'search',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'deepseek'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({targeted:true,broad:false,maxQueries:2,maxResults:2,sourceTypes:['official_document','manual'],aiReviewLimit:5});
  let run=scanner.start('manual');run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.counts.verified,1);assert.equal(run.counts.approved,0);assert.equal(run.counts.suspicious,0);assert.equal(store.evidenceCases().length,1);assert.equal(store.evidenceCases()[0].currentSuspicious,false);assert.equal(store.evidenceCases()[0].humanReview.status,'pending');
  const [item]=store.scanItems();assert.equal(item.suspicious,false);assert.equal(item.triage.decision,'reject');assert.equal(item.agentAssessments.length,2);
});
