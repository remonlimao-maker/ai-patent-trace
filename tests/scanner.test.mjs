import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { Scanner, assessPublicEvidence, buildScanQueries, canonicalURL, classifyPublicSource, defaultMonitoringConfig, normalizeMonitoringConfig } from '../lib/scanner.mjs';
import { targetCompany } from '../lib/domain.mjs';
import { createDemo } from '../lib/demo.mjs';
import { indexPatent } from '../lib/vector.mjs';

const waitFor=async predicate=>{for(let i=0;i<100;i++){const value=predicate();if(value)return value;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('timed out');};

test('monitoring policy normalizes lists and validates enabled lanes',()=>{
  const config=normalizeMonitoringConfig({broadTopics:'Wi-Fi 7\n5G RedCap\nWi-Fi 7',watchDomains:'https://example.com/path',excludeDomains:'noise.example',sourceTypes:['manual','expert_blog'],maxQueries:6,maxResults:3});
  assert.deepEqual(config.broadTopics,['Wi-Fi 7','5G RedCap']);
  assert.deepEqual(config.watchDomains,['example.com']);
  assert.deepEqual(config.excludeDomains,['noise.example']);
  assert.throws(()=>normalizeMonitoringConfig({targeted:false,broad:false}),/至少启用一项/);
  assert.throws(()=>normalizeMonitoringConfig({maxQueries:20}),/2–12/);
  assert.throws(()=>normalizeMonitoringConfig({archiveFocused:true,archiveDirectory:'relative/folder'}),/绝对路径/);
});

test('scanner does not start while a patent agent is running',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-scanner-lock-test-')),store=new Store(directory),scanner=new Scanner(store,()=>({tavilyKey:'test-key'}),{autoStart:false,canStart:()=>false});
  t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  assert.throws(()=>scanner.start('manual'),/专利拆解或分析任务正在运行/);assert.equal(store.scanRuns().length,0);
});

test('query plan covers active targets, aliases, watched domains and broad topics',()=>{
  const company=targetCompany({name:'Acme Devices',aliases:'Acme、艾克米',website:'https://acme.example',productLines:'5G 模组',priority:'high'});
  const config={...defaultMonitoringConfig(),maxQueries:5,broadTopics:['Wi-Fi 7'],watchDomains:['expert.example']};
  const queries=buildScanQueries(config,{targetCompanies:[company]},[]);
  assert.equal(queries[0].lane,'targeted');assert.match(queries[0].query,/Acme Devices/);assert.match(queries[0].query,/艾克米/);
  assert.equal(queries.filter(row=>row.lane==='targeted').length,3);assert.equal(queries.filter(row=>row.lane==='broad').length,2);
  assert.equal(queries[0].officialDomain,'acme.example');assert.match(queries[0].query,/product manual/);
  assert.ok(queries.some(row=>row.query.startsWith('site:expert.example')));assert.ok(queries.some(row=>row.lane==='broad' && !row.query.startsWith('site:expert.example')));
});

test('target evidence quality rejects social noise and unverifiable companies while retaining product documents and engineering blogs',()=>{
  const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'5G radio'});
  assert.equal(assessPublicEvidence({title:'Acme X100 launch',url:'https://facebook.com/acme/post',text:'Acme X100 product launch',score:.9},{lane:'targeted',targetCompany:company}).accepted,false);
  assert.equal(assessPublicEvidence({title:'Unrelated phone podcast',url:'https://news.example/podcast',text:'A generic consumer phone discussion.',score:.8},{lane:'targeted',targetCompany:company}).accepted,false);
  const official=assessPublicEvidence({title:'X100 5G NR Product Data Sheet',url:'https://docs.acme.example/x100.pdf',text:'Acme Devices X100 model technical specification for 5G NR radio architecture.',score:.8},{lane:'targeted',targetCompany:company});
  assert.equal(official.accepted,true);assert.equal(official.official,true);assert.ok(official.score>=70);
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
  assert.equal(run.status,'completed');assert.equal(store.scanItems().length,2);assert.equal(run.counts.new,2);
  assert.ok(store.scanItems().some(item=>item.sourceType==='official_document' && item.targetCompanyId===company.id));
  assert.ok(store.scanItems().some(item=>item.sourceType==='expert_blog'));
  assert.ok(store.scanItems().every(item=>item.archive?.rootPath===archiveDirectory));assert.ok(existsSync(join(archiveDirectory,'catalog.json')));
  const catalog=JSON.parse(readFileSync(join(archiveDirectory,'catalog.json'),'utf8'));assert.equal(catalog.documents.length,2);const firstCopy=join(archiveDirectory,catalog.documents[0].copies[0].directory);
  assert.ok(existsSync(join(firstCopy,'content.txt')));assert.ok(existsSync(join(firstCopy,'00-疑似侵权线索说明.md')));assert.ok(existsSync(join(firstCopy,'01-疑似相关原文.txt')));assert.ok(existsSync(join(firstCopy,'02-原始链接.txt')));assert.ok(existsSync(join(archiveDirectory,'00-打开这里-归档总览.md')));
  assert.match(readFileSync(join(firstCopy,'00-疑似侵权线索说明.md'),'utf8'),/原始链接/);assert.match(readFileSync(join(archiveDirectory,'00-打开这里-归档总览.md'),'utf8'),/从这里开始阅读/);
  assert.equal(canonicalURL('https://EXAMPLE.com/a/?utm_source=x#part'),'https://example.com/a');
  assert.equal(classifyPublicSource({title:'Blog analysis',url:'https://notacme.example/post'},company),'expert_blog');
  assert.ok(calls.every(call=>call.options.timeRange==='week' && call.options.maxResults===2));
  let repeated=scanner.start('manual');repeated=await waitFor(()=>{const current=store.scanRun(repeated.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(repeated.status,'completed');assert.equal(store.scanItems().length,2);assert.ok(repeated.counts.duplicate>=2);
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
    if(name==='scanner_document_screening'){assert.equal(data.documents[0].candidatePatents.length,7);selectedProjectId=data.documents[0].candidatePatents[0].projectId;return {items:data.documents.map(document=>({itemId:document.itemId,tier:'high',reason:'DeepSeek 提交：具体型号资料逐字披露 CSI-RS 配置和测量流程。',productName:'5G terminal',model:'X100',version:'',patentProjectIds:[document.candidatePatents[0].projectId],quotes:[quote],gaps:['核对销售版本与发布日期']}))};}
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
  assert.equal(run.status,'completed');assert.equal(run.calls.model,3);assert.equal(run.calls.submitter,2);assert.equal(run.calls.reviewer,1);assert.ok(run.calls.extract>=1);assert.equal(run.counts.suspicious,1);assert.equal(run.counts.approved,1);
  const [item]=store.scanItems();assert.equal(item.kind,'web_extract');assert.equal(item.suspicious,true);assert.equal(item.triage.tier,'high');assert.equal(item.triage.provider,'dual_agent');assert.equal(item.triage.decision,'approve');assert.equal(item.agentAssessments.length,2);assert.deepEqual(item.triage.quotes,[quote]);assert.deepEqual(item.triage.patentProjectIds,[selectedProjectId]);assert.match(item.text,/X100 terminal receives RRC/);assert.match(item.url,/docs\.acme\.example/);
  const archiveCatalog=JSON.parse(readFileSync(join(archiveDirectory,'catalog.json'),'utf8')),readable=readFileSync(join(archiveDirectory,archiveCatalog.documents[0].copies[0].directory,'00-疑似侵权线索说明.md'),'utf8');assert.match(readable,/双 Agent 通过/);assert.match(readable,/X100 terminal receives RRC/);assert.match(readable,/https:\/\/docs\.acme\.example/);
  const [evidence]=store.evidenceCases();assert.equal(evidence.scanItemId,item.id);assert.equal(evidence.snapshots[0].text,item.text);assert.equal(evidence.consensus.provider,'dual_agent');assert.equal(evidence.humanReview.status,'pending');assert.equal(evidence.assessments.length,2);assert.deepEqual(evidence.assessments.map(row=>row.provider),['deepseek','deepseek']);assert.deepEqual(evidence.assessments.map(row=>row.agentRole),['submitter','reviewer']);
});

test('single-patent scan searches the web and exposes only the selected patent to both Agents',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'single-patent-scan-test-')),store=new Store(directory),selected={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-SELECTED-001',title:'选中的功率控制专利'},other={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-OTHER-002',title:'不应进入本轮的专利'};
  store.saveProject(selected);store.saveProject(other);indexPatent(store,selected);indexPatent(store,other);const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'无线终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});const otherFeature=other.claims[0].features[0],stamp=new Date().toISOString();store.saveScanItem({id:'existing-single-scope-item',title:'Earlier Acme X900 record',url:'https://docs.acme.example/x900',canonicalUrl:'https://docs.acme.example/x900',domain:'docs.acme.example',text:'Earlier content about Acme X900 5G CSI-RS.',kind:'web_extract',sha256:'old-hash',sourceType:'official_document',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,publishedDate:'2026-09-17',relevanceScore:.8,evidenceQuality:{accepted:true,score:80},screening:[{projectId:other.id,patentNumber:other.patentNumber,title:other.title,score:70,matchedFeatures:1,totalFeatures:10,matchedFeatureIds:[otherFeature.id],signals:[otherFeature.label],status:'candidate',analysisLevel:'feature'}],triage:null,agentAssessments:[],suspicious:false,status:'new',seenCount:1,firstSeenAt:stamp,lastSeenAt:stamp,capturedAt:stamp,updatedAt:stamp});
  const quote='Acme X900 terminal receives RRC configuration including CSI-RS resources and reports CQI.';let planPortfolio=[],submittedPatentIds=[],reviewedPatentIds=[];
  const modelFactory=(settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_query_plan'){planPortfolio=data.patentPortfolio;return {queries:[{query:'Acme Devices X900 CSI-RS technical manual',lane:'targeted',targetCompanyId:company.id,rationale:'针对选中专利检索'}]};}if(name==='scanner_document_screening'){submittedPatentIds=data.documents.flatMap(document=>document.candidatePatents.map(patent=>patent.projectId));return {items:data.documents.map(document=>({itemId:document.itemId,tier:'high',reason:'原文披露选中专利的候选特征。',productName:'terminal',model:'X900',version:'',patentProjectIds:[selected.id],quotes:[quote],gaps:['核对版本']}))};}reviewedPatentIds=data.documents.flatMap(document=>document.candidatePatents.map(patent=>patent.projectId));return {items:data.documents.map(document=>({itemId:document.itemId,decision:'approve',tier:'high',reason:'复核同意。',productName:'terminal',model:'X900',version:'',patentProjectIds:[selected.id],quotes:[quote],gaps:['人工核对销售时间']}))};}});
  const searchFactory=(_key,_signal,onCall)=>({search:async()=>{onCall('search');return [{title:'Acme X900 5G Product Manual',url:'https://docs.acme.example/x900',text:`Public technical document. ${quote}`,kind:'web_extract',score:.98,publishedDate:'2026-09-18'}];}}),getSettings=provider=>provider?{tavilyKey:'search',apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{tavilyKey:'search',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});scanner.saveConfig({targeted:true,broad:false,maxQueries:2,maxResults:2,sourceTypes:['official_document','manual'],aiReviewLimit:5});
  let run=scanner.start('single_patent',selected.id);run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.patentScope.mode,'single');assert.equal(run.patentScope.projectId,selected.id);assert.deepEqual(planPortfolio.map(project=>project.id),[selected.id]);assert.deepEqual([...new Set(submittedPatentIds)],[selected.id]);assert.deepEqual([...new Set(reviewedPatentIds)],[selected.id]);
  const [item]=store.scanItems();assert.deepEqual(new Set(item.screening.map(row=>row.projectId)),new Set([selected.id,other.id]));assert.deepEqual(item.triage.patentProjectIds,[selected.id]);assert.equal(item.suspicious,true);
});

test('pending review completes old matched clues without calling search',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-pending-review-test-')),store=new Store(directory),project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-PENDING-001'};
  store.saveProject(project);indexPatent(store,project);const company=targetCompany({name:'Acme Devices',aliases:'Acme',website:'https://acme.example',productLines:'无线终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});const feature=project.claims[0].features[0],quote='X300 terminal receives CSI-RS configuration and measures the configured reference signal.';
  const item={id:'pending-item',title:'Acme X300 technical manual',url:'https://docs.acme.example/x300',canonicalUrl:'https://docs.acme.example/x300',domain:'docs.acme.example',text:`Public product manual. ${quote}`,kind:'web_extract',sha256:'pending-hash',sourceType:'manual',lane:'targeted',targetCompanyId:company.id,company:company.name,inScope:true,publishedDate:'2026-09-01',relevanceScore:.9,evidenceQuality:{accepted:true,score:90},screening:[{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:88,matchedFeatures:1,totalFeatures:project.claims.flatMap(claim=>claim.features).length,matchedFeatureIds:[feature.id],signals:[feature.label],status:'candidate',analysisLevel:'feature'}],triage:null,agentAssessments:[],suspicious:false,status:'new',seenCount:1,firstSeenAt:new Date().toISOString(),lastSeenAt:new Date().toISOString(),capturedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};store.saveScanItem(item);
  const modelFactory=(settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{onCall('model');if(name==='scanner_document_screening')return {items:[{itemId:data.documents[0].itemId,tier:'high',reason:'具体型号资料披露候选特征。',productName:'terminal',model:'X300',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['核对销售版本']}]};return {items:[{itemId:data.documents[0].itemId,decision:'approve',tier:'high',reason:'原文、型号和候选特征可以逐字核验。',productName:'terminal',model:'X300',version:'',patentProjectIds:[project.id],quotes:[quote],gaps:['人工复核销售时间']}]};}});
  const getSettings=provider=>provider?{apiKey:`${provider}-key`,model:`${provider}-model`,provider,apiStyle:'chat'}:{agentRouting:{submitterProvider:'deepseek',reviewerProvider:'glm'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,modelFactory});t.after(()=>{scanner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  assert.equal(scanner.pendingReviewItems().length,1);let run=scanner.startPendingReview();run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.calls.search,0);assert.equal(run.calls.extract,0);assert.equal(run.counts.screened,1);assert.equal(run.counts.verified,1);
  const reviewed=store.scanItem(item.id);assert.deepEqual(reviewed.agentAssessments.map(row=>row.agentRole),['submitter','reviewer']);assert.equal(reviewed.triage.provider,'dual_agent');assert.equal(reviewed.suspicious,true);assert.equal(scanner.pendingReviewItems().length,0);
});

test('reviewer rejection blocks a submitter candidate from the evidence-case table',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-dual-agent-reject-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),isDemo:false,claimsApproved:true,products:[],mappings:[],mappingHistory:[],patentNumber:'CN-GATE-001'};store.saveProject(project);indexPatent(store,project);
  const company=targetCompany({name:'Gate Devices',aliases:'Gate',website:'https://gate.example',productLines:'终端',priority:'high'});store.saveScope({id:'default',targetCompanies:[company]});
  const quote='Gate X2 measures CSI-RS and reports CQI for link adaptation.';
  const modelFactory=(_settings,_signal,onCall)=>({json:async(_task,data,_schema,name)=>{
    onCall('model');
    if(name==='scanner_query_plan')return {queries:[{query:'Gate Devices X2 product manual',lane:'targeted',targetCompanyId:company.id,rationale:'测试门禁'}]};
    if(name==='scanner_document_screening')return {items:data.documents.map(document=>({itemId:document.itemId,tier:'high',reason:'初筛提交该候选。',productName:'terminal',model:'X2',version:'',patentProjectIds:[document.candidatePatents[0].projectId],quotes:[quote],gaps:['核对版本']}))};
    return {items:data.documents.map(document=>({itemId:document.itemId,decision:'reject',tier:'low',reason:'型号上下文不足，拒绝提交。',productName:'',model:'',version:'',patentProjectIds:[],quotes:[],gaps:['补充官方型号资料']}))};
  }});
  const searchFactory=(_key,_signal,onCall)=>({search:async()=>{onCall('search');return [{title:'Gate X2 Manual',url:'https://docs.gate.example/x2',text:`Public technical manual. ${quote}`,kind:'web_extract',score:.95,publishedDate:'2026-09-01'}];}});
  const getSettings=provider=>provider==='deepseek'?{tavilyKey:'search',apiKey:'deepseek-key',model:'deepseek-test',provider:'deepseek',apiStyle:'chat'}:{tavilyKey:'search',agentRouting:{submitterProvider:'deepseek',reviewerProvider:'deepseek'}};
  const scanner=new Scanner(store,getSettings,{autoStart:false,searchFactory,modelFactory});t.after(()=>scanner.close());scanner.saveConfig({targeted:true,broad:false,maxQueries:2,maxResults:2,sourceTypes:['official_document','manual'],aiReviewLimit:5});
  let run=scanner.start('manual');run=await waitFor(()=>{const current=store.scanRun(run.id);return ['completed','failed'].includes(current.status)?current:null;});
  assert.equal(run.status,'completed');assert.equal(run.counts.verified,1);assert.equal(run.counts.approved,0);assert.equal(run.counts.suspicious,0);assert.equal(store.evidenceCases().length,0);
  const [item]=store.scanItems();assert.equal(item.suspicious,false);assert.equal(item.triage.decision,'reject');assert.equal(item.agentAssessments.length,2);
});
