import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import ExcelJS from 'exceljs';
import { createApp } from '../server.mjs';
import { createDemo } from '../lib/demo.mjs';
import { digest, id, now, newEvidenceDocument } from '../lib/domain.mjs';
import { syncEvidenceCase } from '../lib/evidence-case.mjs';

test('HTTP workflow: import, create, evidence, review, invalidation, exports and local security',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-http-test-'));const app=createApp({directory});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const request=(path,body,method='POST',headers={})=>fetch(base+path,{method,headers:{'Content-Type':'application/json','X-App-Token':app.token,...headers},...(body?{body:JSON.stringify(body)}:{})});
  let r=await request('/api/projects',{},'POST',{'X-App-Token':'invalid'});assert.equal(r.status,403);
  r=await request('/api/projects',{},'POST',{Origin:'https://attacker.example'});assert.equal(r.status,403);
  // Node's fetch implementation protects the Host header and silently replaces
  // caller-provided values. Use the lower-level client so this test exercises the
  // server's DNS-rebinding guard instead of fetch's header normalization.
  const forgedHostStatus=await new Promise((resolve,reject)=>{
    const raw=httpRequest(base+'/api/projects',{headers:{Host:'attacker.example'}},response=>{
      response.resume();response.on('end',()=>resolve(response.statusCode));
    });
    raw.on('error',reject);raw.end();
  });
  assert.equal(forgedHostStatus,403);
  r=await fetch(base+'/data/settings.json');assert.equal(r.status,404);
  r=await fetch(base+'/app.js');assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  r=await fetch(base+'/hierarchy-search.js');assert.equal(r.status,200);assert.match(await r.text(),/buildHierarchySearchIndex/);
  r=await fetch(base+'/intake-hierarchy.js');assert.equal(r.status,200);assert.match(await r.text(),/buildIntakeHierarchy/);
  r=await fetch(base+'/review-navigation.js');assert.equal(r.status,200);assert.match(await r.text(),/reviewDestinationRoute/);
  const demo=(await(await fetch(base+'/api/projects')).json()).projects[0];
  r=await request(`/api/projects/${demo.id}/products`,{name:'real data'});assert.equal(r.status,400);
  const content='1. 一种装置，包括压力传感器。';
  r=await request('/api/import',{name:'claims.txt',base64:Buffer.from(content).toString('base64')});assert.equal(r.status,200);
  const imported=await r.json();assert.equal(imported.text,content);
  r=await request('/api/projects',{title:'HTTP test',claimText:imported.text,fileId:imported.file.id,jurisdiction:'中国'});assert.equal(r.status,201);
  let p=await r.json();const url=`/api/projects/${p.id}`;
  r=await request('/api/projects',{title:'重复正文测试',patentNumber:'CN-DUPLICATE-TEXT',claimText:content,jurisdiction:'中国'});assert.equal(r.status,409);assert.match((await r.json()).error,/重复专利资产.*不建议重复添加/);
  r=await request(url+'/claims',{claims:[{number:'1',text:content,parentNumbers:[],features:[{label:'压力传感器',text:content}]}]});assert.equal(r.status,200);
  p=await r.json();assert.equal(p.claimsApproved,false);const confirmationStamp=now();app.store.saveScanItem({id:'confirmation-scan',title:'Pressure sensor manual',url:'https://docs.example.com/confirmation',canonicalUrl:'https://docs.example.com/confirmation',domain:'docs.example.com',text:content,sha256:'confirmation-scan-sha',kind:'web_extract',sourceType:'manual',lane:'targeted',query:'pressure sensor',targetCompanyId:null,company:'Example',inScope:true,publishedDate:'',capturedAt:confirmationStamp,firstSeenAt:confirmationStamp,lastSeenAt:confirmationStamp,seenCount:1,status:'new',suspicious:false,evidenceQuality:{accepted:false,score:0},screening:[],patentStates:{},triage:null});
  r=await request(url+'/approve-claims',{approved:true,rematch:'none'},'POST',{'X-Project-Version':p.updatedAt});assert.equal(r.status,200);p=await r.json();assert.equal(p.claimsApproved,true);assert.ok(p.claimsApprovedAt);assert.equal(p.claimsApprovedBy,'本地用户');assert.equal(p.matching.mode,'none');assert.deepEqual(app.store.scanItem('confirmation-scan').screening,[]);
  r=await request(url+'/claims',{claims:[{number:'1',text:content,parentNumbers:[],features:[{label:'压力传感器',text:content}]}]},'POST',{'X-Project-Version':p.updatedAt});assert.equal(r.status,200);p=await r.json();assert.equal(p.claimsApproved,false);assert.equal(p.claimsApprovedAt,null);assert.equal(p.claimsApprovedBy,'');
  r=await request(url+'/approve-claims',{approved:true,rematch:'full'},'POST',{'X-Project-Version':p.updatedAt});assert.equal(r.status,200);p=await r.json();assert.equal(p.claimsApproved,true);assert.equal(p.matching.mode,'full_local');assert.ok(p.matching.scanItems>=1);assert.ok(app.store.scanItem('confirmation-scan').screening.some(candidate=>candidate.projectId===p.id));
  const staleVersion=p.updatedAt;r=await request(url,{title:'HTTP test updated'},'PATCH',{'X-Project-Version':staleVersion});assert.equal(r.status,200);p=await r.json();
  r=await request(url,{title:'Stale overwrite'},'PATCH',{'X-Project-Version':staleVersion});assert.equal(r.status,409);assert.match((await r.json()).error,/其他同事/);
  const batchText='(10)申请公布号 CN 118765432 A\n(54)发明名称：批量导入测试专利\n权利要求书\n1. 一种批量导入装置，包括控制器。\n说明书\n正文。';
  r=await request('/api/import',{name:'CN118765432A.txt',base64:Buffer.from(batchText).toString('base64')});assert.equal(r.status,200);const batchFile=await r.json();
  r=await request('/api/projects/batch/preview',{items:[{fileId:batchFile.file.id,text:batchFile.text},{fileId:batchFile.file.id,text:batchFile.text}]});assert.equal(r.status,200);const previewRows=(await r.json()).rows,preview=previewRows[0];assert.equal(preview.patentNumber,'CN118765432A');assert.equal(preview.status,'ready');assert.equal(previewRows[1].status,'duplicate');
  r=await request('/api/projects/batch',{items:[{...preview,technicalFocus:'传感器'}]});assert.equal(r.status,201);const batchCreated=await r.json();assert.equal(batchCreated.created.length,1);assert.equal(batchCreated.created[0].patentNumber,'CN118765432A');
  r=await request('/api/projects/batch',{items:[{...preview,technicalFocus:'传感器'}]});assert.equal(r.status,400);
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('专利资产');sheet.addRow(['专利名称','专利号','权利覆盖市场','专利类型','技术方向','权利要求原文']);sheet.addRow(['Excel 导入专利','CN118765433B','中国','发明专利','无线传感器','1. 一种无线传感器，包括控制器。']);
  const xlsx=Buffer.from(await workbook.xlsx.writeBuffer());r=await request('/api/import',{name:'portfolio.xlsx',base64:xlsx.toString('base64')});assert.equal(r.status,200);const excelFile=await r.json();assert.equal(excelFile.spreadsheet.rowCount,1);
  r=await request('/api/projects/batch/preview',{items:[{fileId:excelFile.file.id,spreadsheet:true}]});assert.equal(r.status,200);const excelPreview=(await r.json()).rows[0];assert.equal(excelPreview.patentNumber,'CN118765433B');assert.equal(excelPreview.technicalFocus,'无线传感器');
  r=await request('/api/projects/batch',{items:[excelPreview]});assert.equal(r.status,201);assert.equal((await r.json()).created[0].patentNumber,'CN118765433B');
  r=await request('/api/projects/batch',{items:[excelPreview]});assert.equal(r.status,400);
  r=await request('/api/projects/batch',{items:[{...excelPreview,rowNumber:2.5,patentNumber:'CN118765434B'}]});assert.equal(r.status,400);
  r=await request('/api/scope',null,'GET');assert.equal(r.status,200);assert.equal((await r.json()).targetCompanies.length,0);
  r=await request('/api/scope/companies',{name:'Test',aliases:'Test Corp、测试公司',website:'https://www.test.example/products',markets:'中国',productLines:'Sensors',priority:'high'});assert.equal(r.status,201);
  const targetCompany=await r.json();assert.equal(targetCompany.status,'active');assert.deepEqual(targetCompany.aliases,['Test Corp','测试公司']);
  r=await request('/api/scope/companies',{name:'Another',aliases:'Test Corp'});assert.equal(r.status,400);
  r=await request('/api/scope/companies',{name:'Different Name',website:'https://docs.test.example/'});assert.equal(r.status,400);assert.match((await r.json()).error,/官网/);
  r=await request('/api/monitoring',null,'GET');assert.equal(r.status,200);let monitoring=await r.json();assert.equal(monitoring.config.enabled,false);assert.equal(monitoring.items.length,0);assert.equal(monitoring.ignoredItems.length,0);assert.ok(monitoring.patentAnalysis.some(item=>item.projectId===p.id && item.status==='pending'));assert.equal(monitoring.stats.pendingPatents,monitoring.patentAnalysis.filter(item=>item.status==='pending').length);
  r=await request('/api/monitoring/config',{enabled:false,aiAgent:false,extractFullText:true,targeted:true,broad:true,cadenceHours:72,timeRange:'month',sourceTypes:['manual','expert_blog'],broadTopics:'wireless sensors',watchDomains:'expert.example',excludeDomains:'noise.example',excludeCompanies:'华为\nHuawei',maxQueries:5,maxResults:3,aiReviewLimit:12},'PATCH');assert.equal(r.status,200);const monitoringConfig=await r.json();assert.equal(monitoringConfig.cadenceHours,72);assert.deepEqual(monitoringConfig.watchDomains,['expert.example']);assert.deepEqual(monitoringConfig.excludeCompanies,['华为','Huawei']);assert.equal(monitoringConfig.aiReviewLimit,12);
  r=await request('/api/monitoring/runs',{});assert.equal(r.status,400);
  const snapshotText='Test M1 public manual discloses a pressure sensor controlled by a processor.',scanItem={id:id(),title:'Test M1 Manual',url:'https://docs.test.example/m1',canonicalUrl:'https://docs.test.example/m1',domain:'docs.test.example',text:snapshotText,sha256:digest(snapshotText),kind:'web_extract',sourceType:'manual',lane:'targeted',query:'Test M1 manual',targetCompanyId:targetCompany.id,company:'Test',inScope:true,publishedDate:'2026-09-01',capturedAt:now(),firstSeenAt:now(),lastSeenAt:now(),seenCount:1,status:'new',suspicious:true,evidenceQuality:{accepted:true,official:true,score:90},screening:[{projectId:p.id,patentNumber:p.patentNumber,title:p.title,score:88,matchedFeatures:1,totalFeatures:1,matchedFeatureIds:[p.claims[0].features[0].id],signals:['压力传感器'],status:'candidate',analysisLevel:'feature',method:'hybrid'}],triage:{tier:'medium',reason:'具体型号资料与候选技术特征相关。',productName:'Sensor',model:'M1',version:'',patentProjectIds:[p.id],quotes:['pressure sensor controlled by a processor'],gaps:['核对产品版本'],provider:'deepseek',modelName:'deepseek-test',assessedAt:now()}};
  app.store.saveScanItem(scanItem);
  const unmatchedItem={...scanItem,id:id(),url:'https://docs.test.example/unmatched',canonicalUrl:'https://docs.test.example/unmatched',sha256:digest(snapshotText+' unmatched'),screening:[],suspicious:false,triage:null};app.store.saveScanItem(unmatchedItem);
  const ignoredItem={...scanItem,id:id(),url:'https://docs.test.example/ignored',canonicalUrl:'https://docs.test.example/ignored',sha256:digest(snapshotText+' ignored'),status:'ignored'};app.store.saveScanItem(ignoredItem);
  r=await request(`/api/monitoring/items/${scanItem.id}`,{status:'ignored',projectId:p.id},'PATCH');assert.equal(r.status,200);r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.items.length,0);assert.ok(monitoring.patentGroups.find(group=>group.projectId===p.id)?.ignored.relations>=1);r=await request(`/api/monitoring/patents/${p.id}`,null,'GET');let patentMonitoring=await r.json();assert.ok(patentMonitoring.ignoredItems.some(item=>item.id===scanItem.id));
  r=await request(`/api/monitoring/items/${scanItem.id}`,{status:'new',projectId:p.id},'PATCH');assert.equal(r.status,200);
  r=await request('/api/monitoring',null,'GET');assert.equal(r.status,200);monitoring=await r.json();assert.equal(monitoring.stats.total,1);assert.equal(monitoring.stats.unmatched,1);assert.equal(monitoring.stats.ignored,1);r=await request(`/api/monitoring/patents/${p.id}`,null,'GET');patentMonitoring=await r.json();assert.deepEqual(patentMonitoring.items.map(item=>item.id),[scanItem.id]);assert.deepEqual(patentMonitoring.ignoredItems.map(item=>item.id),[ignoredItem.id]);
  r=await request(`/api/monitoring/items/${ignoredItem.id}`,{status:'new'},'PATCH');assert.equal(r.status,200);
  r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.stats.total,2);assert.equal(monitoring.stats.ignored,0);
  r=await request(`/api/monitoring/items/${ignoredItem.id}`,{status:'ignored'},'PATCH');assert.equal(r.status,200);
  r=await request('/api/monitoring/review-export.xlsx',null,'GET');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/spreadsheetml/);assert.match(r.headers.get('content-disposition'),/monitoring-pending/);
  let exportBook=new ExcelJS.Workbook();await exportBook.xlsx.load(Buffer.from(await r.arrayBuffer()));assert.equal(exportBook.getWorksheet('专利分工').getRow(6).getCell(5).value,p.title);assert.equal(exportBook.getWorksheet('专利分工').getRow(6).getCell(13).value,1);assert.equal(exportBook.getWorksheet('待审线索').getRow(6).getCell(9).value,scanItem.url);assert.equal(exportBook.getWorksheet('待审线索').rowCount,6);
  const evidenceCase=syncEvidenceCase(app.store,scanItem,'test-run');
  const archiveDirectory=join(directory,'scan-archive');r=await request('/api/monitoring/config',{archiveFocused:true,archiveDirectory},'PATCH');assert.equal(r.status,200);
  r=await request('/api/monitoring/archive',null,'GET');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/gzip');assert.match(r.headers.get('content-disposition'),/AI-Patent-Trace-scan-archive/);const archiveBytes=Buffer.from(await r.arrayBuffer());assert.equal(archiveBytes[0],0x1f);assert.equal(archiveBytes[1],0x8b);
  r=await request('/api/review-cases',null,'GET');assert.equal(r.status,200);let reviewCases=await r.json();assert.equal(reviewCases.stats.pending,1);assert.equal(reviewCases.stats.todo,1);assert.equal(reviewCases.stats.nextStep,0);assert.equal(reviewCases.stats.stopped,0);assert.equal(reviewCases.cases[0].snapshotCount,1);assert.ok(!('text' in reviewCases.cases[0]));
  r=await request('/api/review-workspace',null,'GET');assert.equal(r.status,200);const reviewWorkspace=await r.json();assert.equal(reviewWorkspace.reviewCases.stats.todo,1);assert.ok(Array.isArray(reviewWorkspace.reviewAssignment.rows));
  r=await request('/api/review-cases/review-export.xlsx',null,'GET');assert.equal(r.status,200);exportBook=new ExcelJS.Workbook();await exportBook.xlsx.load(Buffer.from(await r.arrayBuffer()));assert.equal(exportBook.getWorksheet('专利分工').getRow(6).getCell(13).value,1);assert.equal(exportBook.getWorksheet('待审线索').getRow(6).getCell(16).value,evidenceCase.id);
  r=await request('/api/portfolio',null,'GET');assert.equal(r.status,200);assert.equal((await r.json()).preferences.historySuccessMarkingEnabled,false);
  r=await request('/api/monitoring/history-success',{projectId:p.id,companyKey:targetCompany.id,enabled:true});assert.equal(r.status,409);
  r=await request('/api/system-preferences',{historySuccessMarkingEnabled:true},'PATCH');assert.equal(r.status,200);assert.equal((await r.json()).historySuccessMarkingEnabled,true);
  r=await request('/api/monitoring/history-success',{projectId:p.id,companyKey:targetCompany.id,enabled:true});assert.equal(r.status,200);
  r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.stats.history,2);assert.equal(monitoring.stats.historyRelations,2);assert.equal(monitoring.patentGroups.find(group=>group.projectId===p.id).historyCompanyCount,1);
  r=await request(`/api/monitoring/patents/${p.id}`,null,'GET');patentMonitoring=await r.json();assert.ok(patentMonitoring.historyItems.some(item=>item.id===scanItem.id));assert.ok(!patentMonitoring.items.some(item=>item.id===scanItem.id));
  r=await request('/api/review-cases',null,'GET');reviewCases=await r.json();assert.equal(reviewCases.stats.history,1);assert.ok(reviewCases.cases[0].historySuccessProjectIds.includes(p.id));
  r=await request('/api/monitoring/history-success',{projectId:p.id,companyKey:targetCompany.id,enabled:false});assert.equal(r.status,200);
  r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.stats.history,0);
  r=await request('/api/system-preferences',{historySuccessMarkingEnabled:false},'PATCH');assert.equal(r.status,200);assert.equal((await r.json()).historySuccessMarkingEnabled,false);
  r=await request(`/api/review-cases/${evidenceCase.id}`,null,'GET');assert.equal(r.status,200);let reviewCase=await r.json();assert.equal(reviewCase.snapshots[0].text,snapshotText);assert.equal(reviewCase.scanStatus,'new');
  r=await request(`/api/review-cases/${evidenceCase.id}`,{projectId:p.id,status:'in_review',conclusion:'continue_investigation',reviewerRole:'patent_engineer',reviewer:'李工',note:'已核对型号，继续收集销售与版本证据。'},'PATCH');assert.equal(r.status,200);reviewCase=await r.json();assert.equal(reviewCase.projectId,p.id);assert.equal(reviewCase.humanReview.reviewer,'李工');assert.equal(reviewCase.humanReview.humanAuthored,true);
  r=await request(`/api/review-cases/${evidenceCase.id}`,{projectId:p.id,status:'closed',conclusion:'infringement_opinion',reviewerRole:'lawyer',reviewer:'王律师',note:'经人工逐项审查形成的专家意见。'},'PATCH');assert.equal(r.status,200);reviewCase=await r.json();assert.equal(reviewCase.reviewHistory.length,1);assert.equal(reviewCase.humanReview.conclusion,'infringement_opinion');assert.equal(app.store.evidenceRelationReview(evidenceCase.id,p.id).humanReview.reviewer,'王律师');
  r=await request('/api/review-cases',null,'GET');assert.equal(r.status,200);reviewCases=await r.json();assert.equal(reviewCases.stats.todo,0);assert.equal(reviewCases.stats.nextStep,1);assert.equal(reviewCases.stats.stopped,0);
  r=await request('/api/monitoring',null,'GET');assert.equal(r.status,200);monitoring=await r.json();assert.equal(monitoring.stats.humanReviewedRelations,1);
  r=await request(`/api/monitoring/patents/${p.id}`,null,'GET');patentMonitoring=await r.json();assert.ok(!patentMonitoring.items.some(item=>item.id===scanItem.id));
  r=await request('/api/review-cases/review-export.xlsx',null,'GET');assert.equal(r.status,200);exportBook=new ExcelJS.Workbook();await exportBook.xlsx.load(Buffer.from(await r.arrayBuffer()));assert.equal(exportBook.getWorksheet('专利分工').rowCount,5);assert.equal(exportBook.getWorksheet('待审线索').rowCount,5);
  const scanIntakeInput={scanItemId:scanItem.id,projectId:p.id,firstConfirmedBy:'陈召娣'};
  r=await request('/api/evidence',scanIntakeInput);assert.equal(r.status,201);const scanDocument=await r.json();assert.equal(scanDocument.text,snapshotText);assert.equal(scanDocument.scanItemId,scanItem.id);assert.equal(scanDocument.intakeStatus,'pending');assert.equal('text' in app.store.evidenceDocument(scanDocument.id),false);
  assert.deepEqual(scanDocument.intakeProjectIds,[p.id]);assert.equal(scanDocument.firstConfirmedBy,'陈召娣');assert.ok(scanDocument.firstConfirmedAt);const firstConfirmedAt=scanDocument.firstConfirmedAt;
  assert.equal(scanDocument.company,'Test');assert.equal(scanDocument.productName,'Sensor');assert.equal(scanDocument.model,'M1');assert.equal(scanDocument.documentType,'manual');
  r=await request(`/api/evidence/${scanDocument.id}`,null,'GET');assert.equal(r.status,200);const scanDocumentDetail=await r.json();assert.equal(scanDocumentDetail.scanReview.triage.reason,scanItem.triage.reason);assert.equal(scanDocumentDetail.scanReview.query,scanItem.query);assert.equal(scanDocumentDetail.scanReview.screening[0].projectId,p.id);assert.equal(scanDocumentDetail.humanReviews[p.id].humanReview.reviewer,'王律师');assert.equal(scanDocumentDetail.humanReviews[p.id].humanReview.note,'经人工逐项审查形成的专家意见。');assert.equal(scanDocumentDetail.humanReviews[p.id].reviewHistory.length,1);
  r=await request(`/api/evidence/${scanDocument.id}`,{title:scanDocument.title,targetCompanyId:targetCompany.id,company:'Test',productName:'Sensor Pro',model:'M1-Pro',version:'2026.1',documentType:'manual',market:'中国',locator:'产品手册第 12 页'},'PATCH');assert.equal(r.status,200);const supplemented=await r.json();assert.equal(supplemented.productName,'Sensor Pro');assert.equal(supplemented.model,'M1-Pro');assert.equal(supplemented.metadataHistory.length,1);assert.equal(supplemented.sha256,scanItem.sha256);
  assert.equal(app.store.scanItem(scanItem.id).status,'promoted');
  r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.stats.promoted,1);r=await request(`/api/monitoring/patents/${p.id}`,null,'GET');patentMonitoring=await r.json();assert.ok(!patentMonitoring.items.some(item=>item.id===scanItem.id));
  r=await request('/api/evidence',null,'GET');assert.equal(r.status,200);const scanDocumentSummary=(await r.json()).documents.find(item=>item.id===scanDocument.id);assert.equal(scanDocumentSummary.scanReview.triage.reason,scanItem.triage.reason);assert.equal(scanDocumentSummary.humanReviews[p.id].humanReview.reviewer,'王律师');assert.equal(scanDocumentSummary.humanReviews[p.id].humanReview.note,'经人工逐项审查形成的专家意见。');
  r=await request(`/api/evidence/${scanDocument.id}`,{intakeStatus:'deferred'},'PATCH');assert.equal(r.status,200);assert.equal((await r.json()).intakeStatus,'deferred');
  r=await request(`/api/evidence/${scanDocument.id}`,{intakeStatus:'excluded'},'PATCH');assert.equal(r.status,200);assert.equal((await r.json()).intakeHistory.length,3);
  r=await request(`/api/evidence/${scanDocument.id}`,{intakeStatus:'returned'},'PATCH');assert.equal(r.status,200);assert.equal((await r.json()).intakeStatus,'returned');assert.equal(app.store.scanItem(scanItem.id).status,'reviewed');
  r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.stats.promoted,0);r=await request(`/api/monitoring/patents/${p.id}`,null,'GET');patentMonitoring=await r.json();assert.ok(!patentMonitoring.items.some(item=>item.id===scanItem.id));
  r=await request('/api/evidence',{...scanIntakeInput,firstConfirmedBy:'曹华雄'});assert.equal(r.status,200);const reactivatedScanDocument=await r.json();assert.equal(reactivatedScanDocument.id,scanDocument.id);assert.equal(reactivatedScanDocument.intakeStatus,'pending');assert.equal(reactivatedScanDocument.intakeHistory.at(-1).from,'returned');assert.equal(reactivatedScanDocument.firstConfirmedBy,'陈召娣');assert.equal(reactivatedScanDocument.firstConfirmedAt,firstConfirmedAt);assert.equal(reactivatedScanDocument.intakeHistory.at(-1).changedBy,'曹华雄');assert.equal(app.store.scanItem(scanItem.id).status,'promoted');
  r=await request('/api/monitoring',null,'GET');monitoring=await r.json();assert.equal(monitoring.stats.promoted,1);
  r=await request('/api/evidence',scanIntakeInput);assert.equal(r.status,409);
  r=await request('/api/vector/status',null,'GET');assert.equal(r.status,200);let vectorStatus=await r.json();assert.equal(vectorStatus.backend,'sqlite-vec');assert.equal(vectorStatus.patents,3);assert.equal(vectorStatus.points,3);
  r=await request('/api/vector/rebuild',{});assert.equal(r.status,200);vectorStatus=await r.json();assert.equal(vectorStatus.patents,3);assert.equal(vectorStatus.points,3);
  r=await request(url+'/products',{name:'Sensor',company:'Test',model:'M1',sourceTitle:'manual',text:'M1 是一种装置，包括压力传感器。'});assert.equal(r.status,201);
  p=await r.json();const product=p.products[0];
  const stored=app.store.project(p.id);stored.mappings=[{id:'row1',productId:product.id,featureId:'C1-F1',claimId:'C1',status:'unknown',evidence:[],reason:'no evidence',gap:'manual',validationNotes:[]}];app.store.saveProject(stored);
  r=await request(url+'/reviews',{mappingId:'row1',status:'direct',note:'not enough'});assert.equal(r.status,400);
  r=await request(url+'/reviews',{mappingId:'row1',status:'unknown',note:'needs more evidence'});assert.equal(r.status,200);
  r=await request(url+'/products/'+product.id+'/sources',{title:'supplement',text:'M1 supplementary text'});assert.equal(r.status,200);
  p=await r.json();assert.equal(p.mappings.length,0);assert.equal(p.mappingHistory[0].mappings[0].review.note,'needs more evidence');
  r=await request('/api/evidence',{title:'M1 teardown',documentType:'teardown',targetCompanyId:targetCompany.id,company:'ignored alias',productName:'Sensor',model:'M1',version:'2026',market:'中国',
    text:'拆解显示 M1 是一种装置，包括压力传感器。',locator:'传感器章节'});assert.equal(r.status,201);
  const document=await r.json();assert.equal(document.company,'Test');assert.equal(document.inScope,true);assert.equal(document.targetCompanyId,targetCompany.id);assert.ok(document.screening.length>=1);assert.ok(document.screening.some(candidate=>candidate.projectId===p.id));
  r=await request('/api/evidence-library',null,'GET');assert.equal(r.status,200);let evidenceLibrary=await r.json();assert.ok(evidenceLibrary.patentCount>=1);assert.ok(evidenceLibrary.clueCount>=1);assert.ok(evidenceLibrary.patents.some(item=>item.projectId===p.id));assert.equal(evidenceLibrary.relativePath,'data/evidence-library');
  const libraryCounts={patents:evidenceLibrary.patentCount,clues:evidenceLibrary.clueCount};
  r=await request('/api/evidence-library/rebuild',{});assert.equal(r.status,200);evidenceLibrary=await r.json();assert.equal(evidenceLibrary.patentCount,libraryCounts.patents);assert.equal(evidenceLibrary.clueCount,libraryCounts.clues);assert.ok(evidenceLibrary.archived>=1);
  r=await request('/api/portfolio',null,'GET');assert.equal(r.status,200);let portfolio=await r.json();assert.ok(portfolio.documents.some(item=>item.id===document.id));
  r=await request(`/api/evidence/${document.id}/attach`,{projectId:p.id});assert.equal(r.status,200);const attachment=await r.json();assert.equal(attachment.productId,product.id);
  assert.equal(attachment.document.intakeStatus,'accepted');assert.equal(attachment.document.intakeHistory.at(-1).to,'accepted');
  r=await request(`/api/evidence/${document.id}/rescreen`,{});assert.equal(r.status,200);assert.equal((await r.json()).screening[0].status,'attached');
  r=await request('/api/evidence/rescreen',{});assert.equal(r.status,200);assert.ok((await r.json()).documents>=2);
  r=await request(url,null,'GET');p=await r.json();assert.ok(p.products[0].sources.some(item=>item.evidenceDocumentId===document.id));
  r=await request('/api/portfolio',null,'GET');portfolio=await r.json();assert.equal(portfolio.scope.targetCompanies.length,1);assert.ok(portfolio.targets.some(item=>item.projectId===p.id && item.productId===product.id && item.inScope));
  r=await request(`/api/scope/companies/${targetCompany.id}`,{status:'paused'},'PATCH');assert.equal(r.status,200);assert.equal((await r.json()).status,'paused');
  r=await request(`/api/evidence/${document.id}`,null,'GET');assert.equal(r.status,200);assert.equal((await r.json()).inScope,false);
  for(const format of ['md','csv','json']){r=await fetch(base+url+'/export?format='+format);assert.equal(r.status,200);assert.ok((await r.text()).length>50);}
  r=await request('/api/settings',{apiKey:'dummy-test-key',tavilyKey:'dummy-search',model:'test-model',baseUrl:'https://api.openai.com/v1',apiStyle:'responses'});assert.equal(r.status,200);const settings=await r.json();assert.equal(settings.modelConfigured,true);assert.ok(!JSON.stringify(settings).includes('dummy'));
  assert.equal(statSync(join(directory,'settings.json')).mode&0o777,0o600);
  r=await request('/api/settings',{apiKey:'',tavilyKey:'',model:'test-model'});assert.equal(r.status,200);assert.match(readFileSync(join(directory,'settings.json'),'utf8'),/dummy-test-key/);
  r=await request('/api/settings',{clearApiKey:true,clearTavilyKey:true});assert.equal(r.status,200);assert.equal((await r.json()).hasApiKey,false);
  r=await request('/api/settings',{baseUrl:'http://example.com/v1'});assert.equal(r.status,400);
});

test('multiple claim sets are presented for a plain-language user choice and the full source is retained',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-claim-set-test-')),app=createApp({directory,seed:false,scannerOptions:{autoStart:false}});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`,request=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':app.token,...headers},body:JSON.stringify(body)});
  const source='1. 一种无线通信方法，包括接收配置信息。\n2. 根据权利要求1所述的方法，包括发送响应。\n1. A wireless communication method comprising receiving configuration.\n2. The method of claim 1 comprising sending a response.';
  let response=await request('/api/projects',{title:'双语权利要求',claimText:source,jurisdiction:'中国'});assert.equal(response.status,201);let project=await response.json();
  assert.equal(project.claimProgress.needsSelection,true);assert.equal(project.claimProgress.claimSets.length,2);assert.deepEqual(project.claimProgress.claimSets.map(item=>item.language),['中文内容','英文内容']);
  const selected=project.claimProgress.claimSets[0];response=await request(`/api/projects/${project.id}/select-claim-set`,{candidateId:selected.id},{'X-Project-Version':project.updatedAt});assert.equal(response.status,200);project=await response.json();
  assert.equal(project.claimProgress.needsSelection,false);assert.equal(project.claimProgress.total,2);assert.match(project.claimText,/一种无线通信方法/);assert.doesNotMatch(project.claimText,/A wireless communication/);assert.equal(project.claimSourceText,source);assert.equal(project.claimTextHistory.at(-1).claimText,source);
});

test('manual claim-only import is cleaned, measured, idempotent and traced without calling a model',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-claim-copy-test-')),app=createApp({directory,seed:false,scannerOptions:{autoStart:false}});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`,request=body=>fetch(base+'/api/projects',{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':app.token},body:JSON.stringify(body)});
  const source='权利要求书\n1. 一种无线通信装置，包括接收机。\n第 1 页 共 2 页\n2. 根据权利要求1所述的装置，还包括发射机。';
  const importRequestId='manual-import-request-001',payload={title:'手工复制权利要求',patentNumber:'CN119000001B',claimText:source,claimSourceUrl:'https://example.com/patent/CN119000001B',importRequestId};
  let response=await request(payload);assert.equal(response.status,201);const project=await response.json();
  assert.equal(project.claimProgress.total,2);assert.doesNotMatch(project.claimText,/权利要求书|第 1 页/);assert.equal(project.claimSourceText,source);assert.equal(project.importSource.mode,'manual_copy');assert.equal(project.importSource.claimOnly,true);assert.equal(project.importSource.claimCount,2);assert.equal(project.importSource.sourceUrl,'https://example.com/patent/CN119000001B');assert.ok(project.importSource.rawCharacters>project.importSource.storedCharacters);
  response=await request(payload);assert.equal(response.status,200);assert.equal((await response.json()).id,project.id);assert.equal(app.store.projects().filter(item=>item.importRequestId===importRequestId).length,1);
  response=await request({title:'乱码权利要求',claimText:'1. 一种装置，包括乱码�。'});assert.equal(response.status,400);assert.match((await response.json()).error,/乱码字符/);
  response=await request({title:'缺少编号',claimText:'一种装置，包括接收机。'});assert.equal(response.status,400);assert.match((await response.json()).error,/第 1 项/);
});

test('Patsnap XLSX refresh updates an existing patent without duplicating the asset',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-claims-refresh-test-')),app=createApp({directory,seed:false,scannerOptions:{autoStart:false}});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`,request=(path,payload,method='POST')=>fetch(base+path,{method,headers:{'Content-Type':'application/json','X-App-Token':app.token},...(payload?{body:JSON.stringify(payload)}:{})});
  let response=await request('/api/projects',{title:'控制发射功率',patentNumber:'CN114466440B',claimText:'1. 一种旧版方法，包括旧配置。',jurisdiction:'中国'});assert.equal(response.status,201);let project=await response.json();
  project.claims=[{id:'C1',number:'1',text:project.claimText,parentNumbers:[],dependencyMode:'all',features:[{id:'C1-F1',label:'旧配置',text:'旧配置'}],coverageWarning:''}];project.claimsApproved=true;project.claimsApprovedAt='2026-09-17T00:00:00.000Z';project.claimsApprovedBy='team';project.products=[{id:'product-1',name:'产品',company:'厂商',model:'M1',version:'1',market:'中国',identityStatus:'confirmed',sources:[],createdAt:'2026-09-17T00:00:00.000Z'}];project.mappings=[{id:'mapping-1',productId:'product-1',featureId:'C1-F1',claimId:'C1',status:'unknown',evidence:[],reason:'旧比对',gap:'',validationNotes:[]}];app.store.saveProject(project);project=app.store.project(project.id);
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('智慧芽导出');sheet.addRow(['公开（公告）号','标题','权利要求','详情页链接']);sheet.addRow(['CN114466440B','控制发射功率的方法及通信设备','1. 一种控制发射功率的方法，包括接收配置信息。\n2. 根据权利要求1所述的方法，还包括发送功率报告。','https://analytics.zhihuiya.com/patent/CN114466440B']);
  const bytes=Buffer.from(await workbook.xlsx.writeBuffer());response=await request('/api/import',{name:'patsnap-claims.xlsx',base64:bytes.toString('base64')});assert.equal(response.status,200);const imported=await response.json();
  response=await request('/api/projects/claims-update/preview',{fileId:imported.file.id});assert.equal(response.status,200);const preview=(await response.json()).rows[0];assert.equal(preview.status,'ready');assert.equal(preview.projectId,project.id);assert.equal(preview.claimCount,2);
  response=await request('/api/projects/claims-update',{items:[{...preview,mode:'patsnap_excel'}]});assert.equal(response.status,200);assert.equal((await response.json()).updated.length,1);
  const projects=(await(await request('/api/projects',null,'GET')).json()).projects;assert.equal(projects.length,1);
  const updated=app.store.project(project.id);assert.match(updated.claimText,/发送功率报告/);assert.equal(updated.claims.length,0);assert.equal(updated.claimsApproved,false);assert.equal(updated.products.length,1);assert.equal(updated.mappings.length,0);assert.equal(updated.mappingHistory.at(-1).mappings[0].id,'mapping-1');assert.match(updated.claimTextHistory.at(-1).claimText,/旧版方法/);assert.equal(updated.importSource.mode,'patsnap_excel');assert.equal(updated.importSource.sourceFileId,imported.file.id);assert.equal(updated.importSource.sourceUrl,'https://analytics.zhihuiya.com/patent/CN114466440B');
  response=await request('/api/projects/claims-update',{items:[{...preview,mode:'patsnap_excel'}]});assert.equal(response.status,409);assert.match((await response.json()).error,/其他同事更新/);
});

test('Patsnap API sync updates claims and immediately starts decomposition',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-patsnap-sync-test-')),claimText='1. 一种无线通信方法，包括接收配置信息。\n2. 根据权利要求1所述的方法，还包括发送功率报告。';
  const app=createApp({directory,seed:false,scannerOptions:{autoStart:false},patsnapFactory:key=>({claims:async numbers=>{assert.equal(key,'patsnap-data-key');assert.deepEqual(numbers,['CN114466440B']);return [{patentNumber:numbers[0],title:'发射功率控制方法',claimText,sourceUrl:'https://connect.zhihuiya.com/shhgy/reportdata/patent-info'}];}}),agentOptions:{modelFactory:()=>({json:async(_task,data)=>({parentNumbers:data.claimNumber==='2'?['1']:[],dependencyMode:'all',features:[{label:`权利要求${data.claimNumber}`,text:data.claimText}]})})}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`,request=(path,payload,method='POST',headers={})=>fetch(base+path,{method,headers:{'Content-Type':'application/json','X-App-Token':app.token,...headers},...(payload?{body:JSON.stringify(payload)}:{})});
  let response=await request('/api/projects',{title:'旧名称',patentNumber:'CN114466440B',claimText:'1. 一种旧方法，包括旧配置。',jurisdiction:'中国'});assert.equal(response.status,201);let project=await response.json();
  response=await request('/api/settings',{provider:'deepseek',apiKey:'model-key',model:'test-model'});assert.equal(response.status,200);
  response=await request('/api/settings/test-patsnap-and-save',{apiKey:'patsnap-data-key',patentNumber:'CN114466440B'});assert.equal(response.status,200);const configured=await response.json();assert.equal(configured.settings.patentSource.configured,true);assert.ok(!JSON.stringify(configured).includes('patsnap-data-key'));
  response=await request(`/api/projects/${project.id}/sync-patsnap`,{},'POST',{'X-Project-Version':project.updatedAt});assert.equal(response.status,202);const started=await response.json();assert.ok(started.run);assert.equal(started.changed,true);
  for(let i=0;i<100 && app.store.run(started.run.id).status!=='completed';i++)await new Promise(resolve=>setTimeout(resolve,10));
  project=app.store.project(project.id);assert.equal(project.claims.length,2);assert.equal(project.importSource.mode,'patsnap_api');assert.match(project.claimText,/发送功率报告/);assert.equal(project.claimsApproved,false);assert.match(project.claimTextHistory.at(-1).claimText,/旧方法/);
  response=await request(`/api/projects/${project.id}/sync-patsnap`,{},'POST',{'X-Project-Version':project.updatedAt});assert.equal(response.status,200);const unchanged=await response.json();assert.equal(unchanged.run,null);assert.equal(unchanged.changed,false);assert.match(unchanged.message,/未重复调用模型/);
});

test('dual Agent credentials are committed only after both providers pass',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-atomic-settings-test-')),app=createApp({directory,seed:false,testModelConnection:async config=>{if(config.apiKey.includes('bad'))throw new Error('simulated provider failure');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`,request=(path,payload)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':app.token},body:JSON.stringify(payload)});
  await request('/api/settings',{provider:'deepseek',apiKey:'old-deepseek',model:'deepseek-flash',submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'});
  await request('/api/settings',{provider:'zhipu_glm',apiKey:'old-glm',model:'glm-5.3',submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'});
  const candidate={submitterProvider:'deepseek',reviewerProvider:'zhipu_glm',profiles:[
    {provider:'deepseek',apiKey:'new-deepseek',model:'deepseek-flash',baseUrl:'https://api.deepseek.com',apiStyle:'chat'},
    {provider:'zhipu_glm',apiKey:'bad-glm',model:'glm-5.3',baseUrl:'https://open.bigmodel.cn/api/paas/v4',apiStyle:'chat'}
  ]};
  let response=await request('/api/settings/test-agent-routing',candidate);assert.equal(response.status,500);
  let stored=readFileSync(join(directory,'settings.json'),'utf8');assert.match(stored,/old-deepseek/);assert.match(stored,/old-glm/);assert.doesNotMatch(stored,/new-deepseek|bad-glm/);
  candidate.profiles[1].apiKey='new-glm';response=await request('/api/settings/test-agent-routing',candidate);assert.equal(response.status,200);
  const result=await response.json();assert.ok(result.settings.providerProfiles.deepseek.verifiedAt);assert.ok(result.settings.providerProfiles.zhipu_glm.verifiedAt);assert.ok(!JSON.stringify(result).includes('new-deepseek'));assert.ok(!JSON.stringify(result).includes('new-glm'));
  stored=readFileSync(join(directory,'settings.json'),'utf8');assert.match(stored,/new-deepseek/);assert.match(stored,/new-glm/);
});

test('shared team login uses an application session instead of browser Basic Auth',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-shared-access-test-')),app=createApp({directory,accessUsername:'team',accessPassword:'office-password-123'});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`;let response=await fetch(base+'/',{redirect:'manual'});assert.equal(response.status,302);assert.match(response.headers.get('location'),/^\/login\?next=/);
  response=await fetch(base+'/api/session');assert.equal(response.status,401);assert.equal(response.headers.get('www-authenticate'),null);
  response=await fetch(base+'/login');assert.equal(response.status,200);assert.match(await response.text(),/登录团队工作区/);
  response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'team',password:'wrong-password'})});assert.equal(response.status,401);
  response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'team',password:'office-password-123'})});assert.equal(response.status,200);const cookie=response.headers.get('set-cookie').split(';')[0];assert.match(cookie,/^patent_trace_session=/);
  response=await fetch(base+'/api/session',{headers:{Cookie:cookie}});assert.equal(response.status,200);const session=await response.json();assert.equal(session.authentication.required,true);assert.equal(session.authentication.username,'team');assert.ok(session.authentication.expiresAt>Date.now());assert.equal(session.authentication.sessionHours,12);assert.equal(session.version,'1.18.44');
  response=await fetch(base+'/api/system-status',{headers:{Cookie:cookie}});assert.equal(response.status,200);const systemStatus=await response.json();assert.ok(systemStatus.memory.totalBytes>0);assert.ok(systemStatus.memory.availableBytes>=0);assert.ok(systemStatus.memory.availableBytes<=systemStatus.memory.totalBytes);assert.ok(['healthy','warning','critical'].includes(systemStatus.memory.pressure));assert.ok(systemStatus.disk.totalBytes>0);assert.ok(systemStatus.disk.availableBytes>=0);assert.ok(systemStatus.disk.availableBytes<=systemStatus.disk.totalBytes);assert.ok(['healthy','warning','critical'].includes(systemStatus.disk.pressure));
  response=await fetch(base+'/api/projects',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json','X-App-Token':session.token},body:JSON.stringify({title:'Team patent',claimText:'1. A team claim.'})});assert.equal(response.status,201);
  response=await fetch(base+'/api/auth/logout',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json','X-App-Token':session.token},body:'{}'});assert.equal(response.status,200);assert.match(response.headers.get('set-cookie'),/Max-Age=0/);
  response=await fetch(base+'/api/session',{headers:{Cookie:cookie}});assert.equal(response.status,401);
});

test('team public collaboration exposes the full workspace and redirects the old read-only path',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-public-admin-test-')),app=createApp({directory,accessPassword:'fallback-password-123',publicAdmin:true});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`;let response=await fetch(base+'/api/session');assert.equal(response.status,200);const session=await response.json();assert.equal(session.publicAdmin,true);assert.equal(session.version,'1.18.44');
  response=await fetch(base+'/public',{redirect:'manual'});assert.equal(response.status,302);assert.equal(response.headers.get('location'),'/');
  response=await fetch(base+'/api/projects',{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':session.token},body:JSON.stringify({title:'Team patent',claimText:'1. A team claim.'})});assert.equal(response.status,201);
});

test('legacy promoted documents recover their exact scan reference on restart',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-legacy-scan-test-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const first=createApp({directory,seed:false,scannerOptions:{autoStart:false}}),patent={...createDemo(),isDemo:false},text='Exact legacy scan snapshot',scanItem={id:id(),title:'Legacy scan',url:'https://example.com/legacy',canonicalUrl:'https://example.com/legacy',domain:'example.com',text,sha256:digest(text),kind:'web_extract',sourceType:'manual',lane:'targeted',query:'legacy',targetCompanyId:null,company:'Example',inScope:false,publishedDate:'',capturedAt:now(),firstSeenAt:now(),lastSeenAt:now(),seenCount:1,status:'promoted',suspicious:true,screening:[{projectId:patent.id,status:'candidate'}],triage:{tier:'medium',patentProjectIds:[patent.id]}};
  first.store.saveProject(patent);
  first.store.saveScanItem(scanItem);const legacy=newEvidenceDocument({title:'Legacy scan',documentType:'manual',company:'Example',productName:'Radio',model:'R1',version:'',market:'中国',url:scanItem.url,text});delete legacy.intakeStatus;delete legacy.intakeHistory;first.store.saveEvidenceDocument(legacy);first.scanner.close();first.store.close();
  const second=createApp({directory,seed:false,scannerOptions:{autoStart:false}}),migrated=second.store.evidenceDocument(legacy.id);assert.equal(migrated.scanItemId,scanItem.id);assert.equal(migrated.textSource,'scan_item');assert.equal(migrated.intakeStatus,'pending');assert.deepEqual(migrated.intakeProjectIds,[patent.id]);assert.equal(migrated.intakeProjectSource,'legacy_scan_ai_match');assert.ok(migrated.intakeProjectBackfilledAt);assert.equal('text' in migrated,false);second.scanner.close();second.store.close();
});
