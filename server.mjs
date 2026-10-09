import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname as systemHostname, networkInterfaces } from 'node:os';
import { Store } from './lib/store.mjs';
import { Agent } from './lib/agent.mjs';
import { createDemo } from './lib/demo.mjs';
import { RELEVANCE_TIERS, relevanceTier } from './public/relevance.js';
import { companyKeyFor, historySuccessGroup } from './public/history-success.js';
import { PATENT_THEMES, patentTheme } from './public/theme.js';
import { reviewWorkflowStage } from './public/review-workflow.js';
import { AppError, id, now, normalize, required, safeURL, source, newProject, newEvidenceDocument, claimSetCandidates, splitPatentClaims, inferClaimDependency, validateClaims, productSummary, STATUSES, EVIDENCE_TYPES, archiveMappings, targetCompany, matchTargetCompany, companyIdentityConflict, resetClaimsApproval, reconcileClaimText } from './lib/domain.mjs';
import { settingsManager, loadEnv, MODEL_PROVIDERS } from './lib/settings.mjs';
import { importDocument, extractPDFText, fileBytes, parsePatentWorkbook } from './lib/importer.mjs';
import { markdownReport, csvReport } from './lib/report.mjs';
import { ModelClient, SearchClient, obj, str, postJSON, verifyModelConnection } from './lib/providers.mjs';
import { ensurePatentIndex, hybridScreenEvidence, indexPatent, rebuildPatentVectors } from './lib/vector.mjs';
import { extractClaims, inspectClaimUpdateRow, inspectPatentDocument, inspectPatentSpreadsheetRow, patentKey, prepareClaimText } from './lib/patent-import.mjs';
import { Scanner } from './lib/scanner.mjs';
import { scanArchiveRoot } from './lib/scan-archive.mjs';
import { emptyHumanReview, evidenceCaseSummary, recordEvidenceRelationReview, syncEvidenceCase } from './lib/evidence-case.mjs';
import { archiveEvidenceCase, archiveEvidenceDocument, ensureEvidenceLibrary, evidenceLibrarySummary, rebuildEvidenceLibrary } from './lib/evidence-library.mjs';
import { publicEvidenceFeed, setEvidencePublication } from './lib/public-evidence.mjs';
import { PatsnapClient, PATSNAP_PATENT_INFO_URL } from './lib/patsnap.mjs';
import { createReviewWorkbook, scanReviewRelations, evidenceReviewRelations } from './lib/review-workbook.mjs';
import { createReviewAssignmentPlan, buildReviewAssignmentReport } from './lib/review-assignment.mjs';
import { readSystemStatus } from './lib/system-status.mjs';

const ROOT=dirname(fileURLToPath(import.meta.url));
loadEnv(ROOT);

function assertUniqueCompany(scope,candidate,excludeId='') {
  const conflict=companyIdentityConflict(scope.targetCompanies,candidate,excludeId);
  if(conflict?.field==='name')throw new AppError(`“${conflict.company.name}”已使用相同的正式名称或别名`);
  if(conflict?.field==='website')throw new AppError(`该官网与已有厂商“${conflict.company.name}”相同，请编辑已有厂商，不要重复添加`);
}

function hostnameFrom(value){
  try{return new URL(`http://${String(value || '')}`).hostname.replace(/^\[|\]$/g,'').toLocaleLowerCase();}catch{return '';}
}

function constantTimeEqual(left,right){
  const digest=value=>createHash('sha256').update(String(value)).digest();
  return timingSafeEqual(digest(left),digest(right));
}

function cookiesFrom(header=''){
  return Object.fromEntries(String(header).split(';').map(part=>part.trim()).filter(Boolean).map(part=>{const separator=part.indexOf('='),value=separator<0?'':part.slice(separator+1);let decoded=value;try{decoded=decodeURIComponent(value);}catch{/* Ignore malformed escaping in an unrelated browser cookie. */}return separator<0?[part,'']:[part.slice(0,separator),decoded];}));
}

async function downloadScanArchive(res,directory){
  const root=scanArchiveRoot(directory);let information;
  try{information=await stat(root);}catch{throw new AppError('扫描归档目录尚未生成，请先启用归档并运行扫描',404);}
  if(!information.isDirectory())throw new AppError('扫描归档路径不是文件夹',409);
  const child=spawn('tar',['-czf','-','--',basename(root)],{cwd:dirname(root),stdio:['ignore','pipe','pipe']});let diagnostic='';
  child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk.toString()).slice(-2000);});
  const completed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(new Error(diagnostic || `tar exited with ${code}`)));});
  const stamp=new Date().toISOString().slice(0,10);
  res.writeHead(200,{'Content-Type':'application/gzip','Content-Disposition':`attachment; filename="AI-Patent-Trace-scan-archive-${stamp}.tar.gz"`});
  await Promise.all([pipeline(child.stdout,res),completed]);
}

export function createApp(options={}) {
  const directory=options.directory || join(ROOT,'data');
  const allowedHostnames=new Set(['127.0.0.1','localhost',...(options.allowedHostnames || [])].map(value=>String(value).toLocaleLowerCase()).filter(Boolean)),accessUsername=String(options.accessUsername || 'team'),accessPassword=String(options.accessPassword || ''),publicAdmin=Boolean(options.publicAdmin),authRequired=Boolean(accessPassword && !publicAdmin),authSessions=new Map(),loginAttempts=new Map(),sessionHours=Math.min(168,Math.max(1,Number(options.sessionHours) || 12));
  const store=new Store(directory), settings=settingsManager(directory);
  const testModelConnection=options.testModelConnection || verifyModelConnection;
  const patsnapFactory=options.patsnapFactory || (apiKey=>new PatsnapClient(apiKey));
  if(options.seed!==false && !store.projects().length)store.saveProject(createDemo());
  // Upgrade only bundled demo content; preserve its previous state in the local archive.
  if(options.seed!==false)for(const old of store.projects().filter(p=>p.isDemo && p.demoVersion!==2)){
    const replacement=createDemo();replacement.id=old.id;replacement.createdAt=old.createdAt;
    replacement.mappingHistory=[...(old.mappingHistory || []),{archivedAt:now(),reason:'切换为无线通信演示',claims:old.claims,mappings:old.mappings,products:old.products}];
    store.saveProject(replacement);
  }
  for(const project of store.projects())ensurePatentIndex(store,project);
  let scanner;const agent=new Agent(store,settings.get,{...(options.agentOptions || {}),canStart:()=>!scanner?.busy()});
  scanner=new Scanner(store,settings.get,{...(options.scannerOptions || {}),canStart:()=>!agent.busy()});
  // Reviews are synchronized when scan results are saved. Startup only repairs
  // legacy approved or disputed records with no evidence case instead of
  // loading the entire full-text corpus on every restart.
  for(const item of store.scanItemsMissingEvidenceCases())syncEvidenceCase(store,item);
  const token=randomBytes(32).toString('hex');
  const claimProgress=p=>{let total,error='',claimSets=[];try{const candidates=claimSetCandidates(p.claimText);if(candidates.length>1){claimSets=candidates.map(({id,label,language,count,preview,kind,note})=>({id,label,language,count,preview,kind,note}));return {completed:p.claims.length,total:0,complete:false,error:'',needsSelection:true,claimSets};}total=splitPatentClaims(p.claimText).length;}catch(cause){total=p.claims.length;error=cause instanceof AppError?cause.message:'没有识别出可拆解的权利要求，请检查导入内容';}return {completed:p.claims.length,total,complete:Boolean(total && p.claims.length===total),error,needsSelection:false,claimSets};};
  const preparedClaimInput=value=>{
    const original=required(value,'权利要求原文'),direct=prepareClaimText(original),isolated=extractClaims(original),prepared=prepareClaimText(isolated.text || direct.text);
    if(prepared.badCharacterCount)throw new AppError(`权利要求中发现 ${prepared.badCharacterCount} 个乱码字符。请从专利数据库的“权利要求”章节重新复制后再导入`);
    if(!prepared.hasNumberedClaims || !prepared.count)throw new AppError('没有识别到从“1.”或“1、”开始的完整权利要求。请只复制“权利要求”章节，并从第 1 项开始');
    if(prepared.text.length>60000)throw new AppError('权利要求超过 60,000 字符，请确认没有混入说明书、摘要或外文重复文本');
    return {...prepared,original,changed:prepared.text!==original,removedLines:direct.removedLines+prepared.removedLines,removedCharacters:direct.removedCharacters+prepared.removedCharacters};
  };
  const enrich=p=>({...p,claims:p.claims.map(claim=>({...claim,claimType:claim.parentNumbers?.length?'dependent':'independent',dependencySuggestion:inferClaimDependency(claim.text,claim.number)})),claimProgress:claimProgress(p),products:p.products.map(x=>({...x,summary:productSummary(p,x)})),runs:store.runs(p.id)});
  const classifyDocument=(document,scope=store.scope())=>{
    const company=scope.targetCompanies.find(item=>item.id===document.targetCompanyId) || matchTargetCompany(document.company,scope.targetCompanies);
    document.targetCompanyId=company?.id || null;document.inScope=Boolean(company && company.status==='active');return document;
  };
  const hydrateEvidenceDocument=document=>{
    if(document.text || !document.scanItemId)return document;
    try{return {...document,text:store.scanItem(document.scanItemId).text};}
    catch{throw new AppError('关联的扫描正文快照不存在，请检查扫描审计记录',409);}
  };
  const saveEvidenceDocument=document=>{
    const stored={...document};if(stored.scanItemId)delete stored.text;
    const saved=store.saveEvidenceDocument(stored);archiveEvidenceDocument(store,hydrateEvidenceDocument(saved));return saved;
  };
  const migrateLegacyScanReferences=()=>{
    const scans=store.scanItems();
    for(const document of store.evidenceDocuments()){
      if(document.scanItemId || document.fileId || !document.sha256 || !document.url)continue;
      const scan=scans.find(item=>item.status==='promoted' && item.sha256===document.sha256 && item.url===document.url);if(!scan)continue;
      document.scanItemId=scan.id;document.textSource='scan_item';document.intakeStatus ||= document.attachments?.length?'accepted':'pending';document.intakeHistory ||= [];document.legacyScanLinkedAt=now();saveEvidenceDocument(document);
    }
  };
  const migrateLegacyIntakeProjectIds=()=>{
    for(const document of store.evidenceDocuments()){
      if((document.intakeProjectIds || []).length || !document.scanItemId)continue;
      let scan;try{scan=store.scanItem(document.scanItemId);}catch{continue;}
      const reviewedIds=[...new Set((scan.triage?.patentProjectIds || []).map(value=>String(value || '').trim()).filter(Boolean))];
      // A single AI-confirmed patent is unambiguous. When an old record has
      // multiple confirmed patents, keep it untouched for manual resolution.
      if(reviewedIds.length!==1)continue;
      document.intakeProjectIds=reviewedIds;document.intakeProjectSource='legacy_scan_ai_match';document.intakeProjectBackfilledAt=now();saveEvidenceDocument(document);
    }
  };
  const relinkDocuments=()=>{const scope=store.scope();for(const document of store.evidenceDocuments()){
    const before=`${document.targetCompanyId || ''}:${Boolean(document.inScope)}`;classifyDocument(document,scope);
    if(before!==`${document.targetCompanyId || ''}:${Boolean(document.inScope)}`)saveEvidenceDocument(document);
  }};
  migrateLegacyScanReferences();migrateLegacyIntakeProjectIds();relinkDocuments();
  ensureEvidenceLibrary(store);
  const scanReviewFor=(scanItemId,detailed=false)=>{if(!scanItemId)return null;try{const scan=store.scanItem(scanItemId),triage=scan.triage || null,base={scanItemId:scan.id,sourceType:scan.sourceType,lane:scan.lane,query:scan.query || '',capturedAt:scan.capturedAt,publishedDate:scan.publishedDate || null,kind:scan.kind,suspicious:Boolean(scan.suspicious),evidenceQuality:scan.evidenceQuality || null,triage};return detailed?{...base,agentAssessments:scan.agentAssessments || [],screening:scan.screening || [],patentStates:scan.patentStates || {}}:base;}catch{return null;}};
  const evidenceHumanReviewIndex=()=>{const scansByCase=new Map(store.evidenceCaseSummaries().map(item=>[item.id,item.scanItemId])),result=new Map();for(const review of store.evidenceRelationReviews()){const scanItemId=scansByCase.get(review.evidenceCaseId);if(!scanItemId)continue;const reviews=result.get(scanItemId) || {};reviews[review.projectId]=review;result.set(scanItemId,reviews);}return result;};
  const evidenceList=()=>{const humanReviewIndex=evidenceHumanReviewIndex();return store.evidenceDocuments().map(stored=>{const document=hydrateEvidenceDocument(stored);classifyDocument(document);const {text,...summary}=document;return {...summary,scanReview:scanReviewFor(document.scanItemId),humanReviews:humanReviewIndex.get(document.scanItemId) || {},intakeStatus:document.intakeStatus || (document.attachments?.length?'accepted':'pending'),textPreview:text.slice(0,500)};});};
  const patentImportContext=()=>{
    const patentNumbers=new Set(),fileHashes=new Set(),spreadsheetRows=new Set();
    for(const project of store.projects().filter(project=>!project.isDemo)){
      if(project.patentNumber)patentNumbers.add(patentKey(project.patentNumber));
      if(project.fileId)try{const hash=store.file(project.fileId).sha256;if(project.importSource?.mode==='excel')spreadsheetRows.add(`${hash}:${project.importSource.sheetName}:${project.importSource.rowNumber}`);else fileHashes.add(hash);}catch{/* Legacy projects may reference a removed file. */}
    }
    return {patentNumbers,fileHashes,spreadsheetRows};
  };
  const projectByPatentNumber=()=>new Map(store.projects().filter(project=>!project.isDemo && project.patentNumber).map(project=>[patentKey(project.patentNumber),project]));
  const rescreenPortfolio=()=>{const projects=store.projects();for(const stored of store.evidenceDocuments()){const document=hydrateEvidenceDocument(stored);document.screening=hybridScreenEvidence(store,document,projects);saveEvidenceDocument(document);}};
  const rescreenDiscoveries=()=>{const projects=store.projects();for(const item of store.scanItems()){item.screening=hybridScreenEvidence(store,item,projects);item.patentStates={};item.triage=null;item.suspicious=false;store.saveScanItem(item);syncEvidenceCase(store,item);}};
  const fullPortfolioRematch=async()=>{if(agent.busy())throw new AppError('已有专利拆解或分析任务运行中，请等待完成后再全量匹配',409);const projects=store.projects(),index=rebuildPatentVectors(store,projects),matched=await agent.rescreenProjects(projects);return {...index,...matched,mode:'full_local'};};
  const migrateDiscoveryMatching=()=>{const projects=store.projects();let upgraded=0;for(const item of store.scanItems())if(item.matchingVersion!=='hybrid-passage-v3'){item.screening=hybridScreenEvidence(store,item,projects);item.matchingVersion='hybrid-passage-v3';store.saveScanItem(item);if(item.suspicious)syncEvidenceCase(store,item);upgraded++;}return upgraded;};
  migrateDiscoveryMatching();
  const scanRunSummary=run=>{
    const scope=run.patentScope || {},company=run.companyScope || {},lastEvent=run.events?.at(-1);
    return {id:run.id,trigger:run.trigger || '',status:run.status,stage:run.stage || '',progress:Number(run.progress) || 0,createdAt:run.createdAt || null,startedAt:run.startedAt || null,finishedAt:run.finishedAt || null,error:run.error || '',engine:run.engine || '',model:run.model || '',agents:run.agents || null,calls:run.calls || {},counts:run.counts || {},pendingCount:Number(run.pendingCount) || 0,
      sequence:run.sequence?{index:run.sequence.index || 0,total:run.sequence.total || 0,patentNumber:run.sequence.patentNumber || '',title:run.sequence.title || ''}:null,
      patentScope:{mode:scope.mode || '',count:Number(scope.count) || (scope.projectId?1:0),batchSize:Number(scope.batchSize) || 0,batchCount:Number(scope.batchCount) || 0,currentIndex:Number(scope.currentIndex) || 0,executionMode:scope.executionMode || '',projectId:scope.projectId || '',patentNumber:scope.patentNumber || '',title:scope.title || ''},
      companyScope:{mode:company.mode || 'all',targetCompanyId:company.targetCompanyId || '',name:company.name || '',sourceCount:company.sourceUrls?.length || 0,hasDocument:Boolean(company.uploadedItemId),openWeb:company.openWeb!==false,onlySupplied:Boolean(company.onlySupplied)},events:lastEvent?[lastEvent]:[]};
  };
  const patentAnalysis=()=>{const runs=store.scanRuns().filter(run=>run.status==='completed' && run.engine!=='dual-agent-review' && (!run.companyScope || run.companyScope.mode==='all')),projects=store.projects().filter(project=>!project.isDemo);return projects.map(project=>{const covered=runs.filter(run=>{const scope=run.patentScope || {},ids=scope.projectIds || [],results=Array.isArray(run.patentResults)?run.patentResults:[],result=results.find(item=>item.projectId===project.id);if(result)return result.status==='completed';if(results.length && (ids.includes(project.id) || scope.projectId===project.id))return false;if(ids.includes(project.id) || scope.projectId===project.id)return true;if(ids.length || scope.mode!=='portfolio')return false;return Date.parse(project.createdAt || project.updatedAt || 0)<=Date.parse(run.finishedAt || 0);}).sort((a,b)=>Date.parse(b.finishedAt || 0)-Date.parse(a.finishedAt || 0)),last=covered[0] || null,lastAnalyzedAt=last?.finishedAt || null,eligible=Boolean(project.claimsApproved && project.claims?.length),changedAt=project.updatedAt || project.createdAt || null,analyzed=Boolean(eligible && lastAnalyzedAt && Date.parse(lastAnalyzedAt)>=Date.parse(changedAt || 0));return {projectId:project.id,patentNumber:project.patentNumber || '',title:project.title,eligible,analyzed,status:!eligible?'not_ready':analyzed?'analyzed':'pending',lastAnalyzedAt,lastRunId:last?.id || null,changedAt};});};
  const monitoringSets=()=>{const config=scanner.config(),scope=store.scope(),allItems=store.scanItemSummaries(),qualityItems=allItems.filter(item=>item.evidenceQuality?.accepted!==false),candidateRows=item=>(item.screening || []).filter(candidate=>candidate.status==='candidate'),caseById=new Map(store.evidenceCaseSummaries().map(item=>[item.id,item])),closedReviewKeys=new Set(store.evidenceRelationReviews().filter(review=>review.humanReview?.status==='closed').map(review=>{const evidence=caseById.get(review.evidenceCaseId);return evidence?`${evidence.scanItemId}:${review.projectId}`:'';}).filter(Boolean)),relationStatus=(item,candidate)=>historySuccessGroup(scope,candidate.projectId,item)?'history':item.status==='ignored' || item.patentStates?.[candidate.projectId]?.status==='ignored'?'ignored':item.status==='promoted'?'promoted':closedReviewKeys.has(`${item.id}:${candidate.projectId}`)?'reviewed':'active',matchedItems=qualityItems.filter(item=>candidateRows(item).length),activeItems=matchedItems.filter(item=>candidateRows(item).some(candidate=>relationStatus(item,candidate)==='active')),ignoredItems=matchedItems.filter(item=>candidateRows(item).some(candidate=>relationStatus(item,candidate)==='ignored')),historyItems=matchedItems.filter(item=>candidateRows(item).some(candidate=>relationStatus(item,candidate)==='history')),reviewedItems=matchedItems.filter(item=>candidateRows(item).some(candidate=>relationStatus(item,candidate)==='reviewed')),promotedItems=matchedItems.filter(item=>item.status==='promoted');return {config,scope,allItems,qualityItems,matchedItems,candidateRows,relationStatus,activeItems,ignoredItems,historyItems,reviewedItems,promotedItems};};
  const relationTriage=(item,candidate)=>item.patentStates?.[candidate.projectId]?.triage || (item.triage?.patentProjectIds?.includes(candidate.projectId)?item.triage:null);
  const relationTier=(item,candidate)=>relevanceTier(relationTriage(item,candidate));
  const monitoring=()=>{
    const data=monitoringSets(),groups=new Map(),companyCounts=new Map(),emptyTiers=()=>Object.fromEntries(RELEVANCE_TIERS.map(tier=>[tier,0])),tierCounts={active:emptyTiers(),ignored:emptyTiers(),history:emptyTiers()},relationCounts={active:0,ignored:0,history:0};
    for(const item of data.matchedItems)for(const candidate of data.candidateRows(item)){const status=data.relationStatus(item,candidate);if(status==='promoted'||status==='reviewed'){if(status==='reviewed')relationCounts.reviewed=(relationCounts.reviewed || 0)+1;continue;}const key=companyKeyFor(item,data.scope.targetCompanies);if(key!=='name:其他公开来源'){const companies=companyCounts.get(candidate.projectId) || {all:new Set(),history:new Set()};companies.all.add(key);if(status==='history')companies.history.add(key);companyCounts.set(candidate.projectId,companies);}const tier=relationTier(item,candidate),group=groups.get(candidate.projectId) || {projectId:candidate.projectId,active:{relations:0,...emptyTiers()},ignored:{relations:0,...emptyTiers()},history:{relations:0,...emptyTiers()}};group[status].relations++;group[status][tier]++;tierCounts[status][tier]++;relationCounts[status]++;groups.set(candidate.projectId,group);}
    const runs=store.scanRuns().slice(0,30).map(scanRunSummary),stateValues=item=>Object.values(item.patentStates || {}),patentAnalysisRows=patentAnalysis(),archived=[...new Map([...data.activeItems,...data.ignoredItems,...data.historyItems,...data.reviewedItems,...data.promotedItems].filter(item=>item.archive).map(item=>[item.id,item])).values()],revision=`${data.scope.updatedAt || ''}:${data.allItems.reduce((latest,item)=>String(item.updatedAt || item.capturedAt || '')>latest?String(item.updatedAt || item.capturedAt):latest,'')}:${relationCounts.reviewed || 0}`;
    return {config:data.config,items:[],ignoredItems:[],historyItems:[],promotedItems:[],patentGroups:[...groups.values()].map(group=>({...group,companyCount:companyCounts.get(group.projectId)?.all.size || 0,historyCompanyCount:companyCounts.get(group.projectId)?.history.size || 0})),revision,runs,patentAnalysis:patentAnalysisRows,activeRun:runs.find(run=>['queued','running','cancelling'].includes(run.status)) || null,stats:{total:data.activeItems.length,new:data.activeItems.filter(item=>item.status==='new').length,pendingAgentReview:data.activeItems.filter(item=>scanner.needsAgentReview(item)).length,pendingAgentPairs:data.activeItems.reduce((sum,item)=>sum+data.candidateRows(item).filter(row=>data.relationStatus(item,row)==='active' && item.patentStates?.[row.projectId]?.needsAgentReview).length,0),pendingPatents:patentAnalysisRows.filter(item=>item.status==='pending').length,analyzedPatents:patentAnalysisRows.filter(item=>item.status==='analyzed').length,
      suspicious:data.activeItems.filter(item=>item.suspicious || stateValues(item).some(state=>state.suspicious)).length,high:data.activeItems.filter(item=>item.triage?.tier==='high' || stateValues(item).some(state=>state.triage?.tier==='high')).length,aiReviewed:data.activeItems.filter(item=>item.triage && item.triage.provider!=='local' || stateValues(item).some(state=>state.triage?.provider && state.triage.provider!=='local')).length,
      targeted:data.activeItems.filter(item=>item.lane==='targeted').length,broad:data.activeItems.filter(item=>item.lane==='broad').length,inScope:data.activeItems.filter(item=>item.inScope).length,focused:data.activeItems.filter(item=>item.evidenceQuality?.accepted).length,official:data.activeItems.filter(item=>item.evidenceQuality?.official).length,
      ignored:data.ignoredItems.length,history:data.historyItems.length,humanReviewed:data.reviewedItems.length,promoted:data.promotedItems.length,unmatched:data.qualityItems.length-data.matchedItems.length,filtered:data.allItems.length-data.qualityItems.length,activeRelations:relationCounts.active,ignoredRelations:relationCounts.ignored,historyRelations:relationCounts.history,humanReviewedRelations:relationCounts.reviewed || 0,activeTierCounts:tierCounts.active,ignoredTierCounts:tierCounts.ignored,historyTierCounts:tierCounts.history,archived:archived.length,archiveCopies:archived.reduce((sum,item)=>sum+(Number(item.archive?.copies) || 0),0)}};
  };
  const monitoringPatent=projectId=>{const data=monitoringSets(),items=[],ignoredItems=[],historyItems=[];for(const item of data.matchedItems){const candidate=data.candidateRows(item).find(row=>row.projectId===projectId);if(!candidate)continue;const status=data.relationStatus(item,candidate);if(status==='promoted'||status==='reviewed')continue;const state=item.patentStates?.[projectId],relation={...item,screening:[candidate],patentStates:state?{[projectId]:state}:{}};(status==='history'?historyItems:status==='ignored'?ignoredItems:items).push(relation);}return {projectId,revision:`${data.scope.updatedAt || ''}:${data.allItems.reduce((latest,item)=>String(item.updatedAt || item.capturedAt || '')>latest?String(item.updatedAt || item.capturedAt):latest,'')}:${data.reviewedItems.length}`,items,ignoredItems,historyItems};};
  const compactReviewTriage=triage=>triage?Object.fromEntries(['tier','submitterTier','decision','reason','productName','model','version','quotes','provider','modelName','agentRole','assessedAt'].filter(key=>triage[key]!==undefined).map(key=>[key,key==='quotes'?(triage[key] || []).slice(0,8):triage[key]])):null;
  const compactReviewCandidate=candidate=>Object.fromEntries(['projectId','patentNumber','title','score','priority','status','analysisLevel','method','matchedFeatures','totalFeatures','relationGroupCoverage','signals','matchedRelationGroups','matchedIndependentClaimNumbers','matchedDependentClaimNumbers'].filter(key=>candidate?.[key]!==undefined).map(key=>[key,key==='signals'?(candidate[key] || []).slice(0,8):candidate[key]]));
  const compactReviewPatentState=state=>state?{status:state.status || '',triage:compactReviewTriage(state.triage),suspicious:Boolean(state.suspicious),needsAgentReview:Boolean(state.needsAgentReview),lastAgentFailureAt:state.lastAgentFailureAt || null}:null;
  const reviewCaseSummaries=()=>{const scope=store.scope(),summaries=store.evidenceCaseSummaries(),promotedByScan=new Map(),reviewsByCase=new Map();for(const document of store.evidenceDocuments()){if(!document.scanItemId || document.intakeStatus==='returned')continue;const ids=promotedByScan.get(document.scanItemId) || new Set();for(const projectId of document.intakeProjectIds || [])ids.add(projectId);promotedByScan.set(document.scanItemId,ids);}for(const review of store.evidenceRelationReviews()){const reviews=reviewsByCase.get(review.evidenceCaseId) || {};reviews[review.projectId]=review;reviewsByCase.set(review.evidenceCaseId,reviews);}return summaries.map(summary=>{let scan=null;try{scan=store.scanItemSummary(summary.scanItemId);}catch{/* Immutable evidence packages remain available when their scan index is missing. */}const candidates=scan?.screening || summary.candidates || [],patentStates=scan?.patentStates || {},patentReviews=reviewsByCase.get(summary.id) || {},promotedProjectIds=[...(promotedByScan.get(summary.scanItemId) || [])],historySuccessProjectIds=candidates.filter(candidate=>historySuccessGroup(scope,candidate.projectId,scan || summary)).map(candidate=>candidate.projectId),relationIds=new Set([...(summary.currentTriage?.patentProjectIds || []),...Object.keys(patentReviews),...promotedProjectIds,...historySuccessProjectIds]);for(const [projectId,state] of Object.entries(patentStates))if(relevanceTier(state?.triage)==='medium_disputed')relationIds.add(projectId);if(!relationIds.size)for(const candidate of candidates)if(candidate.projectId)relationIds.add(candidate.projectId);const compactCandidates=[],seen=new Set();for(const candidate of candidates)if(relationIds.has(candidate.projectId) && !seen.has(candidate.projectId)){compactCandidates.push(compactReviewCandidate(candidate));seen.add(candidate.projectId);}const compactPatentStates={};for(const projectId of relationIds)if(patentStates[projectId])compactPatentStates[projectId]=compactReviewPatentState(patentStates[projectId]);return {...summary,currentTriage:compactReviewTriage(summary.currentTriage),candidates:compactCandidates,patentStates:compactPatentStates,targetCompanyId:scan?.targetCompanyId || null,company:scan?.company || summary.company || '',evidenceQuality:scan?.evidenceQuality || summary.evidenceQuality,promotedProjectIds,patentReviews,historySuccessProjectIds};});};
  const reviewProjectIds=item=>{if(item.evidenceQuality?.accepted===false)return [];const ids=new Set([...(item.currentTriage?.patentProjectIds || []),...Object.keys(item.patentReviews || {})]),promoted=new Set(item.promotedProjectIds || []);for(const [projectId,state] of Object.entries(item.patentStates || {}))if(relevanceTier(state?.triage)==='medium_disputed')ids.add(projectId);if(!ids.size)for(const candidate of item.candidates || [])if(candidate.projectId)ids.add(candidate.projectId);return [...ids].filter(projectId=>!promoted.has(projectId));};
  const reviewCases=(cases=reviewCaseSummaries())=>{
    const relations=cases.flatMap(item=>reviewProjectIds(item).map(projectId=>({item,projectId,review:item.patentReviews?.[projectId]?.humanReview || emptyHumanReview(),historical:item.historySuccessProjectIds.includes(projectId)}))),activeRelations=relations.filter(row=>!row.historical),statuses=activeRelations.map(row=>row.review.status),stages=activeRelations.map(row=>reviewWorkflowStage(row.review));
    return {cases,library:evidenceLibrarySummary(store),stats:{total:activeRelations.length,history:relations.filter(row=>row.historical).length,pending:statuses.filter(value=>value==='pending').length,inReview:statuses.filter(value=>['in_review','needs_evidence','escalated'].includes(value)).length,
      closed:statuses.filter(value=>value==='closed').length,todo:stages.filter(value=>value==='todo').length,nextStep:stages.filter(value=>value==='next').length,stopped:stages.filter(value=>value==='stopped').length,expertOpinions:activeRelations.filter(row=>row.review.conclusion==='infringement_opinion').length}};
  };
  const reviewAssignment=(evidenceCases=reviewCaseSummaries())=>{
    const projects=store.projects(),scanItems=store.scanItemSummaries(),scope=store.scope(),plan=scope.reviewAssignmentPlan || createReviewAssignmentPlan({projects,scanItems,evidenceCases,scope});
    return {...buildReviewAssignmentReport({plan,projects,scanItems,evidenceCases,scope}),persisted:Boolean(scope.reviewAssignmentPlan)};
  };
  const reviewWorkspace=()=>{const cases=reviewCaseSummaries();return {reviewCases:reviewCases(cases),reviewAssignment:reviewAssignment(cases)};};
  const portfolio=()=>{
    const projects=store.projects(), scope=store.scope();
    const patents=projects.map(p=>({id:p.id,title:p.title,patentNumber:p.patentNumber,jurisdiction:p.jurisdiction,patentType:p.patentType,technicalFocus:p.technicalFocus,reviewTheme:p.reviewTheme || '',theme:patentTheme(p),reviewOwner:p.reviewOwner || '',
      legalStatus:p.legalStatus,claimsApproved:p.claimsApproved,claimsApprovedAt:p.claimsApprovedAt || null,claimsApprovedBy:p.claimsApprovedBy || '',isDemo:p.isDemo,featureCount:p.claims.reduce((n,c)=>n+c.features.length,0),claimCount:p.claims.length,claimProgress:claimProgress(p),productCount:p.products.length,updatedAt:p.updatedAt}));
    const targets=projects.flatMap(p=>p.products.map(product=>{const summary=productSummary(p,product), company=scope.targetCompanies.find(item=>item.id===product.targetCompanyId) || matchTargetCompany(product.company,scope.targetCompanies);return {projectId:p.id,patentTitle:p.title,patentNumber:p.patentNumber,isDemo:p.isDemo,
      productId:product.id,company:product.company,name:product.name,model:product.model,version:product.version,market:product.market,identityStatus:product.identityStatus,
      sourceCount:product.sources.length,targetCompanyId:company?.id || null,inScope:Boolean(company && company.status==='active'),scopePriority:company?.priority || null,...summary};})).sort((a,b)=>Number(b.priority==='priority')-Number(a.priority==='priority') || b.coverage-a.coverage);
    const preferences={historySuccessMarkingEnabled:scope.uiPreferences?.historySuccessMarkingEnabled===true};
    return {patents,documents:evidenceList(),targets,scope,preferences,vector:store.vectorStatus()};
  };
  const json=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
  const downloadReviewWorkbook=async(res,kind)=>{
    const projects=store.projects(),relations=kind==='monitoring'?scanReviewRelations(projects,store.scanItemSummaries(),store.scope()):evidenceReviewRelations(projects,reviewCaseSummaries()),{buffer}=await createReviewWorkbook(kind,relations),stamp=new Date().toISOString().slice(0,10);
    res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="AI-Patent-Trace-${kind}-pending-${stamp}.xlsx"`,'Content-Length':buffer.length});res.end(buffer);
  };
  const sessionCookieName='patent_trace_session';
  const clientAddress=req=>String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const pruneAuthState=(timestamp=Date.now())=>{for(const [sessionId,value] of authSessions)if(value.expiresAt<=timestamp)authSessions.delete(sessionId);for(const [address,value] of loginAttempts)if(value.resetAt<=timestamp)loginAttempts.delete(address);};
  const assertScannerIdle=()=>{if(scanner.busy())throw new AppError('公开扫描正在运行；为避免覆盖同事的数据，请等待完成或先停止扫描',409);};
  const authenticatedSession=req=>{
    if(!authRequired)return null;
    const sessionId=cookiesFrom(req.headers.cookie)[sessionCookieName],session=sessionId && authSessions.get(sessionId);
    if(!session || session.expiresAt<=Date.now()){if(sessionId)authSessions.delete(sessionId);return null;}return session;
  };
  const cookieHeader=(req,value,maxAge)=>{
    const secure=String(req.headers['x-forwarded-proto'] || '').toLocaleLowerCase()==='https';
    return `${sessionCookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure?'; Secure':''}`;
  };
  const body=async req=>{
    if(!req.headers['content-type']?.startsWith('application/json'))throw new AppError('需要 JSON 请求',415);
    let size=0;const chunks=[];
    for await(const chunk of req){size+=chunk.length;if(size>8*1024*1024)throw new AppError('请求超过 8 MB 上限',413);chunks.push(chunk);}
    try{const parsed=JSON.parse(Buffer.concat(chunks).toString());if(!parsed || typeof parsed!=='object' || Array.isArray(parsed))throw new Error();return parsed;}catch{throw new AppError('JSON 格式无效');}
  };
  const assertProjectVersion=(req,project)=>{const expected=String(req.headers['x-project-version'] || '');if(expected && expected!==project.updatedAt)throw new AppError('该专利已被其他同事更新。请刷新页面，确认最新内容后再保存',409);};
  const server=http.createServer(async(req,res)=>{
    const requestStartedAt=Date.now();
    res.once('finish',()=>{const elapsed=Date.now()-requestStartedAt;if(elapsed>=2000)console.warn(`[slow-request] ${req.method} ${String(req.url || '').split('?')[0]} ${res.statusCode} ${elapsed}ms`);});
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    try {
      const requestHostname=hostnameFrom(req.headers.host);
      if(!allowedHostnames.has(requestHostname))throw new AppError('拒绝未知主机访问',403);
      const origin=req.headers.origin;
      if(origin){let originUrl;try{originUrl=new URL(origin);}catch{throw new AppError('拒绝跨站请求',403);}
        if(!['http:','https:'].includes(originUrl.protocol) || !allowedHostnames.has(originUrl.hostname.toLocaleLowerCase()))throw new AppError('拒绝跨站请求',403);
      }
      const url=new URL(req.url,'http://localhost'), path=url.pathname;
      if(req.method==='POST' && path==='/api/auth/login'){
        if(!authRequired)return json(res,{authenticated:true,username:accessUsername});
        const address=clientAddress(req),timestamp=Date.now();pruneAuthState(timestamp);const previous=loginAttempts.get(address),attempt=previous && previous.resetAt>timestamp?previous:{count:0,resetAt:timestamp+15*60*1000};
        if(attempt.count>=10)throw new AppError('登录尝试过多，请 15 分钟后再试',429);
        const input=await body(req),valid=constantTimeEqual(input.username,accessUsername) && constantTimeEqual(input.password,accessPassword);
        if(!valid){attempt.count+=1;loginAttempts.set(address,attempt);throw new AppError(`用户名或密码不正确，还可尝试 ${Math.max(0,10-attempt.count)} 次`,401);}
        loginAttempts.delete(address);const sessionId=randomBytes(32).toString('hex'),maxAge=Math.round(sessionHours*60*60),expiresAt=timestamp+maxAge*1000;authSessions.set(sessionId,{username:accessUsername,createdAt:timestamp,expiresAt});
        res.setHeader('Set-Cookie',cookieHeader(req,sessionId,maxAge));return json(res,{authenticated:true,username:accessUsername});
      }
      if((publicAdmin || authRequired) && req.method==='GET' && ['/public','/public/'].includes(path)){res.writeHead(302,{Location:'/'});return res.end();}
      const session=authenticatedSession(req),loginAsset=req.method==='GET' && ['/login','/login/','/login.js','/login.css','/font.css','/favicon.svg'].includes(path);
      if(authRequired && !session && !loginAsset){
        if(path.startsWith('/api/'))throw new AppError('登录已过期，请重新登录',401);
        const next=`${path}${url.search}`;res.writeHead(302,{Location:`/login?next=${encodeURIComponent(next)}`});return res.end();
      }
      if(authRequired && session && req.method==='GET' && ['/login','/login/'].includes(path)){res.writeHead(302,{Location:'/'});return res.end();}
      if(!['GET','POST','PATCH'].includes(req.method))throw new AppError('不支持此请求方法',405);
      if(req.method!=='GET'){
        const given=Buffer.from(String(req.headers['x-app-token'] || ''));
        const expected=Buffer.from(token);
        if(given.length!==expected.length || !timingSafeEqual(given,expected))throw new AppError('会话已更新，请刷新页面',403);
      }
      if(req.method==='GET' && path==='/api/public/evidence')return json(res,publicEvidenceFeed(store.evidenceCaseSummaries()));
      if(req.method==='POST' && path==='/api/auth/logout'){
        const sessionId=cookiesFrom(req.headers.cookie)[sessionCookieName];if(sessionId)authSessions.delete(sessionId);res.setHeader('Set-Cookie',cookieHeader(req,'',0));return json(res,{authenticated:false});
      }
      if(req.method==='GET' && path==='/api/session')return json(res,{token,settings:settings.publicView(),version:'1.18.44',publicAdmin,authentication:{required:authRequired,username:session?.username || '',expiresAt:session?.expiresAt || null,sessionHours:authRequired?sessionHours:null}});
      if(req.method==='GET' && path==='/api/system-status')return json(res,await readSystemStatus());
      if(req.method==='GET' && path==='/api/portfolio')return json(res,portfolio());
      if(req.method==='PATCH' && path==='/api/system-preferences'){
        const input=await body(req);if(typeof input.historySuccessMarkingEnabled!=='boolean')throw new AppError('请选择是否开放“历史已挖杀成功”人工标记按钮');
        const scope=store.scope();scope.uiPreferences={...(scope.uiPreferences || {}),historySuccessMarkingEnabled:input.historySuccessMarkingEnabled,updatedAt:now(),updatedBy:session?.username || accessUsername};store.saveScope(scope);
        return json(res,{historySuccessMarkingEnabled:scope.uiPreferences.historySuccessMarkingEnabled});
      }
      if(req.method==='GET' && path==='/api/monitoring')return json(res,monitoring());
      if(req.method==='GET' && path==='/api/monitoring/review-export.xlsx')return downloadReviewWorkbook(res,'monitoring');
      if(req.method==='POST' && path==='/api/monitoring/history-success'){
        const input=await body(req),projectId=String(input.projectId || ''),key=String(input.companyKey || '').trim(),enabled=input.enabled;
        const project=store.project(projectId);if(!project || project.isDemo || !key || key.length>250 || typeof enabled!=='boolean')throw new AppError('请选择有效的专利、厂商和归档选项');
        const scope=store.scope();if(scope.uiPreferences?.historySuccessMarkingEnabled!==true)throw new AppError('“历史已挖杀成功”人工标记按钮当前已关闭；如需操作，请先到系统设置中临时开启',409);
        const matches=store.scanItemSummaries().filter(item=>item.evidenceQuality?.accepted!==false && (item.screening || []).some(row=>row.status==='candidate' && row.projectId===projectId) && companyKeyFor(item,scope.targetCompanies)===key),existing=scope.historySuccessGroups?.[projectId]?.[key];
        if(enabled && !matches.length)throw new AppError('该专利与厂商暂无可归档线索，请刷新页面');
        if(!enabled && !existing)throw new AppError('该专利与厂商未标记历史已挖杀成功，请刷新页面');
        const first=matches[0],company=scope.targetCompanies.find(value=>value.id===key),companyName=company?.name || String(first?.company || existing?.companyName || '').trim();
        if(enabled && (!companyName || companyName==='其他公开来源'))throw new AppError('请先确认目标厂商，不能把未归类的公开来源整体标记为历史已挖杀成功');
        scope.historySuccessGroups ||= {};scope.historySuccessGroups[projectId] ||= {};
        if(enabled)scope.historySuccessGroups[projectId][key]={companyKey:key,companyName,markedAt:now(),markedBy:session?.username || accessUsername};
        else {delete scope.historySuccessGroups[projectId][key];if(!Object.keys(scope.historySuccessGroups[projectId]).length)delete scope.historySuccessGroups[projectId];}
        store.saveScope(scope);return json(res,{projectId,companyKey:key,enabled,matchedRelations:matches.length});
      }
      const monitoringPatentMatch=path.match(/^\/api\/monitoring\/patents\/([a-f0-9-]+)$/);
      if(req.method==='GET' && monitoringPatentMatch)return json(res,monitoringPatent(monitoringPatentMatch[1]));
      if(req.method==='GET' && path==='/api/monitoring/archive')return downloadScanArchive(res,scanner.config().archiveDirectory);
      if(req.method==='GET' && path==='/api/review-workspace')return json(res,reviewWorkspace());
      if(req.method==='GET' && path==='/api/review-cases')return json(res,reviewCases());
      if(req.method==='GET' && path==='/api/review-cases/review-export.xlsx')return downloadReviewWorkbook(res,'evidence');
      if(req.method==='GET' && path==='/api/review-assignment')return json(res,reviewAssignment());
      if(req.method==='POST' && path==='/api/review-assignment/snapshot'){
        const input=await body(req),scope=store.scope();
        if(scope.reviewAssignmentPlan && input.replace!==true)throw new AppError('人工审核分工基线已经建立；如需覆盖，请明确选择重新生成',409);
        scope.reviewAssignmentPlan=createReviewAssignmentPlan({projects:store.projects(),scanItems:store.scanItemSummaries(),evidenceCases:reviewCaseSummaries(),scope,createdAt:now()});store.saveScope(scope);return json(res,reviewAssignment(),201);
      }
      const reviewCaseMatch=path.match(/^\/api\/review-cases\/([a-f0-9-]+)$/);
      if(reviewCaseMatch){
        const evidence=store.evidenceCase(reviewCaseMatch[1]);
        if(req.method==='GET'){let scanStatus='unknown',scanSummary=null;try{scanSummary=store.scanItemSummary(evidence.scanItemId);scanStatus=scanSummary.status;}catch{/* The immutable evidence package remains readable if the source index is unavailable. */}const patentReviews=Object.fromEntries(store.evidenceRelationReviews(evidence.id).map(review=>[review.projectId,review]));return json(res,{...evidence,candidates:scanSummary?.screening || evidence.candidates,patentStates:scanSummary?.patentStates || {},patentReviews,scanStatus});}
        if(req.method==='PATCH'){
          const input=await body(req),projectId=String(input.projectId || '').trim(),current=store.evidenceCase(reviewCaseMatch[1]),candidateIds=new Set((current.candidates || []).map(candidate=>candidate.projectId));
          try{for(const candidate of store.scanItemSummary(current.scanItemId)?.screening || [])candidateIds.add(candidate.projectId);}catch{/* An immutable evidence case can outlive its scan index. */}
          if(!projectId)throw new AppError('请选择本次人工审核对应的具体专利');if(!candidateIds.has(projectId))throw new AppError('该资料没有关联到所选专利，请刷新后重试',409);
          const saved=store.saveEvidenceRelationReview(recordEvidenceRelationReview(store.evidenceRelationReview(current.id,projectId),current.id,projectId,input));archiveEvidenceCase(store,{...current,patentReviews:Object.fromEntries(store.evidenceRelationReviews(current.id).map(review=>[review.projectId,review]))});return json(res,saved);
        }
      }
      const publicationMatch=path.match(/^\/api\/review-cases\/([a-f0-9-]+)\/publication$/);
      if(req.method==='PATCH' && publicationMatch){
        const input=await body(req),evidence=store.evidenceCase(publicationMatch[1]);let publicationSource=evidence;
        if(input.published){
          const projectId=String(input.projectId || '').trim(),relationReview=projectId?store.evidenceRelationReview(evidence.id,projectId):null;
          if(!projectId)throw new AppError('请选择要公开的具体专利—资料审核关系');
          if(!relationReview)throw new AppError('必须先保存该专利与资料的具名人工复查意见，才能公开发布');
          let relationAssessment=evidence.consensus;try{relationAssessment=store.scanItem(evidence.scanItemId)?.patentStates?.[projectId]?.triage || relationAssessment;}catch{/* The evidence snapshot remains publishable if the live scan row was archived. */}
          publicationSource={...evidence,humanReview:relationReview.humanReview,consensus:relationAssessment,candidates:(evidence.candidates || []).filter(candidate=>candidate.projectId===projectId)};
        }
        const updated=setEvidencePublication(publicationSource,input);evidence.publication=updated.publication;evidence.publicationHistory=updated.publicationHistory;
        const saved=store.saveEvidenceCase(evidence);archiveEvidenceCase(store,{...saved,patentReviews:Object.fromEntries(store.evidenceRelationReviews(saved.id).map(review=>[review.projectId,review]))});return json(res,evidenceCaseSummary(saved));
      }
      if(req.method==='PATCH' && path==='/api/monitoring/config')return json(res,scanner.saveConfig(await body(req)));
      if(req.method==='POST' && path==='/api/monitoring/runs'){
        const input=await body(req),mode=String(input.mode || (input.projectId?'single':'reanalyze_all')),analysis=patentAnalysis().filter(item=>item.eligible),pending=analysis.filter(item=>!item.analyzed),projectId=String(input.projectId || '').trim();let projectIds=[],trigger='manual';
        if(mode==='single'){if(!projectId)throw new AppError('请选择要分析的专利');projectIds=[projectId];trigger='single_patent';}
        else if(mode==='pending_all'){projectIds=pending.map(item=>item.projectId);trigger='pending_patents_sequential';}
        else if(mode==='reanalyze_all'){projectIds=analysis.map(item=>item.projectId);trigger='reanalyze_all_sequential';}
        else throw new AppError('专利分析范围无效');
        if(!projectIds.length)throw new AppError(mode.startsWith('pending')?'当前没有待分析专利':'没有可分析的已拆解专利');
        return json(res,scanner.start(trigger,projectIds,{companyScope:input.companyScope}),202);
      }
      if(req.method==='POST' && path==='/api/monitoring/review-pending'){const input=await body(req);if(input.mode && !['batch','all'].includes(input.mode))throw new AppError('补审范围无效');return json(res,scanner.startPendingReview({mode:input.mode || 'batch'}),202);}
      const scanRunMatch=path.match(/^\/api\/monitoring\/runs\/([a-f0-9-]+)(\/cancel)?$/);
      if(scanRunMatch){if(req.method==='GET')return json(res,store.scanRun(scanRunMatch[1]));if(req.method==='POST' && scanRunMatch[2]){await body(req);return json(res,scanner.cancel(scanRunMatch[1]));}}
      const scanItemMatch=path.match(/^\/api\/monitoring\/items\/([a-f0-9-]+)$/);
      if(scanItemMatch){const item=store.scanItem(scanItemMatch[1]);if(req.method==='GET')return json(res,item);if(req.method==='PATCH'){
        const input=await body(req),current=store.scanItem(scanItemMatch[1]);if(!['new','reviewed','ignored','promoted'].includes(input.status))throw new AppError('扫描发现状态无效');
        if(input.projectId){if(!current.screening?.some(row=>row.projectId===input.projectId))throw new AppError('该资料没有匹配指定专利',404);current.patentStates ||= {};if(current.status==='ignored'){for(const row of current.screening.filter(row=>row.status==='candidate'))current.patentStates[row.projectId]={...(current.patentStates[row.projectId] || {}),status:'ignored',updatedAt:now()};current.status='new';}current.patentStates[input.projectId]={...(current.patentStates[input.projectId] || {}),status:input.status,updatedAt:now()};}else current.status=input.status;
        return json(res,store.saveScanItem(current));
      }}
      if(req.method==='GET' && path==='/api/scope')return json(res,store.scope());
      if(req.method==='POST' && path==='/api/scope/companies'){
        const input=await body(req);assertScannerIdle();const scope=store.scope();if(scope.targetCompanies.length>=100)throw new AppError('目标厂商已达到 100 家上限');
        const company=targetCompany(input);assertUniqueCompany(scope,company);scope.targetCompanies.push(company);store.saveScope(scope);relinkDocuments();return json(res,company,201);
      }
      const companyMatch=path.match(/^\/api\/scope\/companies\/([a-f0-9-]+)$/);
      if(req.method==='PATCH' && companyMatch){
        const input=await body(req);assertScannerIdle();const scope=store.scope(), index=scope.targetCompanies.findIndex(item=>item.id===companyMatch[1]);
        if(index<0)throw new AppError('目标厂商不存在',404);
        const company=targetCompany(input,scope.targetCompanies[index]);assertUniqueCompany(scope,company,company.id);scope.targetCompanies[index]=company;store.saveScope(scope);relinkDocuments();return json(res,company);
      }
      if(req.method==='GET' && path==='/api/vector/status')return json(res,store.vectorStatus());
      if(req.method==='POST' && path==='/api/vector/rebuild'){await body(req);assertScannerIdle();return json(res,await fullPortfolioRematch());}
      if(req.method==='GET' && path==='/api/evidence-library')return json(res,evidenceLibrarySummary(store));
      if(req.method==='POST' && path==='/api/evidence-library/rebuild'){await body(req);return json(res,rebuildEvidenceLibrary(store));}
      if(req.method==='GET' && path==='/api/evidence')return json(res,{documents:evidenceList()});
      if(req.method==='POST' && path==='/api/evidence/rescreen'){await body(req);const documents=store.evidenceDocuments().length;rescreenPortfolio();return json(res,{documents});}
      if(req.method==='POST' && path==='/api/evidence'){
        const input=await body(req);
        let scanItem=null,existingScanDocument=null;if(input.scanItemId){
          scanItem=store.scanItem(input.scanItemId);existingScanDocument=store.evidenceDocuments().find(document=>document.scanItemId===scanItem.id) || null;
          if(existingScanDocument && existingScanDocument.intakeStatus!=='returned')throw new AppError('这条扫描资料已进入待核实线索',409);
          input.projectId=required(input.projectId,'归属专利',100);const selectedCandidate=(scanItem.screening || []).find(candidate=>candidate.projectId===input.projectId && candidate.status==='candidate');
          if(!selectedCandidate)throw new AppError('所选专利不是这条资料的有效候选，请刷新后重试',409);
          input.firstConfirmedBy=required(input.firstConfirmedBy,'首次确认人',120);
          const triage=scanItem.triage || {},typeMap={manual:'manual',teardown:'teardown',whitepaper:'whitepaper',certification:'certification'};
          input.text=scanItem.text;input.url=scanItem.url;input.title=input.title || scanItem.title;input.fileId=null;
          input.targetCompanyId ||= scanItem.targetCompanyId || '';
          input.company ||= scanItem.company || '厂商待核实';input.productName ||= triage.productName || '产品待核实';input.model ||= triage.model || '型号待核实';input.version ||= triage.version || '待核实';
          input.documentType ||= typeMap[scanItem.sourceType] || 'other';input.locator ||= `AI Patent Trace Agent · ${scanItem.capturedAt || now()}`;
        } else if(input.fileId)store.file(input.fileId);
        if(!existingScanDocument && store.evidenceDocuments().length>=1000)throw new AppError('待核实线索已达到 1000 份上限，请先处理或归档旧资料');
        const scope=store.scope(), selected=input.targetCompanyId && scope.targetCompanies.find(item=>item.id===input.targetCompanyId);
        if(input.targetCompanyId && !selected)throw new AppError('所选目标厂商不存在，请刷新后重试');
        if(selected){input.company=selected.name;input.market ||= selected.markets?.[0] || '待核实';}
        input.market ||= '待核实';
        const document=classifyDocument(newEvidenceDocument(input),scope);if(scanItem){document.scanItemId=scanItem.id;document.textSource='scan_item';document.intakeProjectIds=[input.projectId];document.firstConfirmedBy=input.firstConfirmedBy;document.firstConfirmedAt=now();document.intakeHistory=[{from:'monitoring',to:'pending',changedAt:document.firstConfirmedAt,source:'human',changedBy:input.firstConfirmedBy}];}
        if(existingScanDocument){document.id=existingScanDocument.id;document.createdAt=existingScanDocument.createdAt;document.intakeProjectIds=[...new Set([...(existingScanDocument.intakeProjectIds || []),...(document.intakeProjectIds || [])])];document.firstConfirmedBy=existingScanDocument.firstConfirmedBy || document.firstConfirmedBy;document.firstConfirmedAt=existingScanDocument.firstConfirmedAt || document.firstConfirmedAt;document.intakeHistory=[...(existingScanDocument.intakeHistory || []),{from:'returned',to:'pending',changedAt:now(),source:'human',changedBy:input.firstConfirmedBy}];}
        document.screening=hybridScreenEvidence(store,document,store.projects());const saved=saveEvidenceDocument(document);
        if(scanItem){scanItem.status='promoted';store.saveScanItem(scanItem);}return json(res,hydrateEvidenceDocument(saved),existingScanDocument?200:201);
      }
      const evidenceMatch=path.match(/^\/api\/evidence\/([a-f0-9-]+)(?:\/(rescreen|attach))?$/);
      if(evidenceMatch){
        const stored=store.evidenceDocument(evidenceMatch[1]), document=hydrateEvidenceDocument(stored), action=evidenceMatch[2] || '';
        if(req.method==='GET' && !action)return json(res,{...classifyDocument(document),scanReview:scanReviewFor(document.scanItemId,true),humanReviews:evidenceHumanReviewIndex().get(document.scanItemId) || {}});
        if(req.method==='PATCH' && !action){
          const input=await body(req),current=hydrateEvidenceDocument(store.evidenceDocument(evidenceMatch[1])),hasStatus=Object.hasOwn(input,'intakeStatus'),status=String(input.intakeStatus || ''),metadataKeys=['title','targetCompanyId','company','productName','model','version','documentType','market','locator'],hasMetadata=metadataKeys.some(key=>Object.hasOwn(input,key));
          if(!hasStatus && !hasMetadata)throw new AppError('没有可保存的线索信息');
          if(hasStatus && !['pending','deferred','excluded','returned'].includes(status))throw new AppError('待核实线索状态无效');
          if(hasStatus && status==='returned'){
            if(!current.scanItemId)throw new AppError('人工导入资料没有原始公开扫描记录，不能退回');
            if(current.attachments?.length || current.intakeStatus==='accepted')throw new AppError('已关联目标管线的资料不能直接退回；请保留现有调查记录');
            const scanItem=store.scanItem(current.scanItemId);scanItem.status='reviewed';store.saveScanItem(scanItem);
          }
          if(hasMetadata){
            const scope=store.scope(),targetCompanyId=String(input.targetCompanyId || ''),selected=targetCompanyId?scope.targetCompanies.find(item=>item.id===targetCompanyId):null;if(targetCompanyId && !selected)throw new AppError('所选目标厂商不存在，请刷新后重试');
            const before=Object.fromEntries(metadataKeys.map(key=>[key,current[key] ?? '']));
            current.title=required(input.title ?? current.title,'资料标题',300);current.targetCompanyId=selected?.id || null;current.company=selected?.name || required(input.company ?? current.company,'厂商名称',200);current.productName=required(input.productName ?? current.productName,'产品名称',200);current.model=required(input.model ?? current.model,'产品型号',200);
            current.version=String(input.version ?? current.version ?? '待核实').trim().slice(0,100) || '待核实';current.documentType=EVIDENCE_TYPES.includes(input.documentType)?input.documentType:current.documentType;current.market=String(input.market ?? current.market ?? '待核实').trim().slice(0,100) || '待核实';current.locator=String(input.locator ?? current.locator ?? '').trim().slice(0,300);classifyDocument(current,scope);
            current.metadataHistory ||= [];current.metadataHistory.push({changedAt:now(),source:'human',before});current.screening=hybridScreenEvidence(store,current,store.projects());
          }
          if(hasStatus){const previous=current.intakeStatus || (current.attachments?.length?'accepted':'pending');if(previous!==status){current.intakeHistory ||= [];current.intakeHistory.push({from:previous,to:status,changedAt:now(),source:'human'});current.intakeStatus=status;}}
          const saved=saveEvidenceDocument(current);return json(res,hydrateEvidenceDocument(saved));
        }
        if(req.method==='POST' && action==='rescreen'){
          await body(req);const current=hydrateEvidenceDocument(store.evidenceDocument(evidenceMatch[1]));current.screening=hybridScreenEvidence(store,current,store.projects());const saved=saveEvidenceDocument(current);return json(res,hydrateEvidenceDocument(saved));
        }
        if(req.method==='POST' && action==='attach'){
          const input=await body(req), current=hydrateEvidenceDocument(store.evidenceDocument(evidenceMatch[1])), project=store.project(input.projectId);
          if(project.isDemo)throw new AppError('演示专利不能接收真实外部资料');
          store.assertIdle(project.id);current.attachments ||= [];current.screening ||= [];
          if(current.attachments.some(x=>x.projectId===project.id))throw new AppError('这份资料已经关联到该专利资产');
          let product=project.products.find(x=>normalize(x.company)===normalize(current.company) && normalize(x.model)===normalize(current.model));
          const evidence=source({title:current.title,text:current.text,url:current.url,locator:current.locator,fileId:current.fileId,documentType:current.documentType,evidenceDocumentId:current.id});
          if(product){
            if(product.sources.length>=8)throw new AppError('这款产品已达到 8 份资料上限');
            if(current.targetCompanyId)product.targetCompanyId=current.targetCompanyId;
            product.sources.push(evidence);archiveMappings(project,'从待核实线索补充证据',product.id);
          } else {
            if(project.products.length>=6)throw new AppError('该专利已达到 6 款目标产品上限，请拆分调查范围');
            product={id:id(),name:current.productName,company:current.company,targetCompanyId:current.targetCompanyId || null,model:current.model,version:current.version,market:current.market,url:current.url,
              identityStatus:'unverified',sources:[evidence],createdAt:now()};project.products.push(product);
          }
          store.saveProject(project);current.attachments.push({projectId:project.id,productId:product.id,attachedAt:now()});
          const screening=current.screening.find(row=>row.projectId===project.id);
          if(screening)screening.status='attached';
          else current.screening.push({projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:0,matchedFeatures:0,
            totalFeatures:project.claims.flatMap(claim=>claim.features).length,matchedFeatureIds:[],signals:[],status:'attached',screenedAt:now()});
          const previous=current.intakeStatus || 'pending';current.intakeStatus='accepted';current.intakeHistory ||= [];if(previous!=='accepted')current.intakeHistory.push({from:previous,to:'accepted',changedAt:now(),source:'patent_attachment',projectId:project.id,productId:product.id});
          const saved=saveEvidenceDocument(current);return json(res,{document:hydrateEvidenceDocument(saved),projectId:project.id,productId:product.id});
        }
      }
      if(req.method==='GET' && path==='/api/projects/parse-batch')return json(res,agent.batchStatus());
      if(req.method==='POST' && path==='/api/projects/parse-batch'){
        await body(req);const projectIds=store.projects().filter(project=>!project.isDemo).flatMap(project=>{const progress=claimProgress(project);return !progress.needsSelection && !progress.error && progress.total>progress.completed?[project.id]:[];});
        if(!projectIds.length)throw new AppError('当前没有剩余未拆解的专利；已完成拆解但尚未人工确认的专利不需要重复消耗 Token');
        return json(res,agent.startParseBatch(projectIds),202);
      }
      const parseBatchCancel=path.match(/^\/api\/projects\/parse-batch\/([a-f0-9-]+)\/cancel$/);
      if(req.method==='POST' && parseBatchCancel){await body(req);return json(res,agent.cancelParseBatch(parseBatchCancel[1]));}
      if(req.method==='GET' && path==='/api/projects')return json(res,{projects:store.projects().map(p=>({id:p.id,title:p.title,patentNumber:p.patentNumber,jurisdiction:p.jurisdiction,isDemo:p.isDemo,updatedAt:p.updatedAt,productCount:p.products.length,featureCount:p.claims.reduce((n,c)=>n+c.features.length,0),claimProgress:claimProgress(p),claimsApproved:Boolean(p.claimsApproved),sourceCount:p.products.reduce((n,x)=>n+x.sources.length,0)}))});
      if(req.method==='POST' && path==='/api/projects/claims-update/preview'){
        const input=await body(req),file=store.file(input.fileId);
        if(file.type!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')throw new AppError('请选择智慧芽导出的 XLSX 文件');
        const workbook=await parsePatentWorkbook(await fileBytes(directory,file.id)),projects=projectByPatentNumber(),seen=new Set(),rows=[];
        for(const sourceRow of workbook.rows){
          const key=patentKey(sourceRow.patentNumber),project=key?projects.get(key):null,row=inspectClaimUpdateRow({...sourceRow,file},project);
          if(key && seen.has(key)){row.status='error';row.messages.push('同一文件中该专利号出现多次，请只保留一行完整权利要求');}
          if(key)seen.add(key);rows.push(row);
        }
        return json(res,{rows,matched:rows.filter(row=>['ready','warning','unchanged'].includes(row.status)).length});
      }
      if(req.method==='POST' && path==='/api/projects/claims-update'){
        const input=await body(req);if(!Array.isArray(input.items) || !input.items.length || input.items.length>200)throw new AppError('每批请选择 1–200 件待更新专利');
        assertScannerIdle();const seen=new Set(),prepared=[];
        for(const item of input.items){
          const project=store.project(String(item.projectId || ''));store.assertIdle(project.id);
          if(project.isDemo)throw new AppError('演示专利不能更新权利要求');
          if(seen.has(project.id))throw new AppError(`专利 ${project.patentNumber || project.title} 在本批中重复`);seen.add(project.id);
          if(item.projectUpdatedAt && item.projectUpdatedAt!==project.updatedAt)throw new AppError(`专利 ${project.patentNumber || project.title} 已被其他同事更新，请重新预览`,409);
          if(item.patentNumber && patentKey(item.patentNumber)!==patentKey(project.patentNumber))throw new AppError(`专利号 ${item.patentNumber} 与所选资产不一致`);
          const claims=preparedClaimInput(item.claimText);if(normalize(claims.text)===normalize(project.claimText))throw new AppError(`专利 ${project.patentNumber || project.title} 的权利要求没有变化`);
          const mode=item.mode==='patsnap_excel'?'patsnap_excel':'patsnap_manual',sourceUrl=safeURL(item.sourceUrl);
          let file=null;if(item.fileId){file=store.file(item.fileId);if(mode==='patsnap_excel' && file.type!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')throw new AppError(`${file.name} 不是 XLSX 文件`);}
          prepared.push({project,claims,mode,sourceUrl,file,sheetName:String(item.sheetName || '').slice(0,100),rowNumber:Number(item.rowNumber) || null,stats:item.claimImportStats || {}});
        }
        const updated=[];
        for(const item of prepared){
          const project=item.project;archiveMappings(project,'导入新版权利要求原文');
          project.claimTextHistory=[...(project.claimTextHistory || []),{archivedAt:now(),reason:'导入新版权利要求原文前的版本',claimText:project.claimText,claims:project.claims,claimsApproved:project.claimsApproved,claimsApprovedAt:project.claimsApprovedAt || null,claimsApprovedBy:project.claimsApprovedBy || '',importSource:project.importSource || null}].slice(-10);
          project.claimText=item.claims.text;if(item.claims.text!==item.claims.original)project.claimSourceText=item.claims.original;else delete project.claimSourceText;
          project.claims=[];resetClaimsApproval(project);project.searchPlan=[];
          project.importSource={mode:item.mode,claimOnly:true,sourceUrl:item.sourceUrl,sourceFileId:item.file?.id || null,fileName:item.file?.name || '',fileSha256:item.file?.sha256 || '',sheetName:item.sheetName,rowNumber:item.rowNumber,
            claimCount:item.claims.count,rawCharacters:item.stats.rawCharacters || item.claims.original.length,storedCharacters:item.claims.text.length,removedLines:item.stats.removedLines || item.claims.removedLines,removedCharacters:item.stats.removedCharacters || item.claims.removedCharacters,importedAt:now()};
          const saved=store.saveProject(project);indexPatent(store,saved);updated.push({id:saved.id,title:saved.title,patentNumber:saved.patentNumber,claimCount:item.claims.count,updatedAt:saved.updatedAt});
        }
        return json(res,{updated});
      }
      if(req.method==='POST' && path==='/api/projects/batch/preview'){
        const input=await body(req);if(!Array.isArray(input.items) || !input.items.length || input.items.length>20)throw new AppError('每批请选择 1–20 份专利文件');
        const context=patentImportContext(),rows=[];
        for(const item of input.items){
          const file=store.file(item.fileId);
          if(item.spreadsheet){
            if(file.type!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')throw new AppError(`${file.name} 不是 XLSX 文件`);
            const workbook=await parsePatentWorkbook(await fileBytes(directory,file.id));
            for(const sourceRow of workbook.rows){
              const rowKey=`${file.sha256}:${sourceRow.sheetName}:${sourceRow.rowNumber}`;
              const row=inspectPatentSpreadsheetRow({...sourceRow,file,fileDuplicate:context.spreadsheetRows.has(rowKey)},context);rows.push(row);
              if(row.patentNumber)context.patentNumbers.add(patentKey(row.patentNumber));if(rows.length>200)throw new AppError('每批最多预览 200 件专利');
            }
          }else{
            if(typeof item.text!=='string' || !item.text.trim())throw new AppError(`${file.name} 没有可识别文字`);
            const row=inspectPatentDocument({file,text:item.text},context);rows.push(row);context.fileHashes.add(file.sha256);if(row.patentNumber)context.patentNumbers.add(patentKey(row.patentNumber));
          }
        }
        return json(res,{rows});
      }
      if(req.method==='POST' && path==='/api/projects/batch'){
        const input=await body(req);if(!Array.isArray(input.items) || !input.items.length || input.items.length>200)throw new AppError('每批请选择 1–200 件待导入专利');
        if(store.projects().filter(project=>!project.isDemo).length+input.items.length>5000)throw new AppError('专利资产库已达到 5,000 件上限');
        const context=patentImportContext(),prepared=[],batchFiles=new Map();
        for(const item of input.items){
          const file=store.file(item.fileId),number=String(item.patentNumber || '').trim(),numberKey=patentKey(number),isExcel=file.type==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          if(!isExcel && context.fileHashes.has(file.sha256))throw new AppError(`${file.name} 与资产库中的文件重复`);
          const previousFile=batchFiles.get(file.sha256);if(previousFile && (previousFile!==file.id || !isExcel))throw new AppError(`${file.name} 在本批中重复`);batchFiles.set(file.sha256,file.id);
          const rowNumber=Number(item.rowNumber),sheetName=String(item.sheetName || '').trim().slice(0,100);
          if(isExcel){if(!sheetName || !Number.isInteger(rowNumber) || rowNumber<1 || rowNumber>5000)throw new AppError(`${file.name} 的工作表行无效`);const rowKey=`${file.sha256}:${sheetName}:${rowNumber}`;if(context.spreadsheetRows.has(rowKey))throw new AppError(`${file.name} 的工作表行已导入`);context.spreadsheetRows.add(rowKey);}
          if(numberKey && context.patentNumbers.has(numberKey))throw new AppError(`专利号 ${number} 已在资产库中`);
          const preparedClaims=preparedClaimInput(item.claimText),project=newProject({title:item.title,patentNumber:number,jurisdiction:item.jurisdiction || '中国',patentType:item.patentType || 'invention',technicalFocus:item.technicalFocus || '待分类',claimText:preparedClaims.text,fileId:file.id});
          project.importSource={mode:isExcel?'excel':'claims_file',claimOnly:true,fileName:file.name,fileSha256:file.sha256,claimCount:preparedClaims.count,rawCharacters:item.claimImportStats?.rawCharacters || preparedClaims.original.length,storedCharacters:preparedClaims.text.length,removedLines:item.claimImportStats?.removedLines || preparedClaims.removedLines,removedCharacters:item.claimImportStats?.removedCharacters || preparedClaims.removedCharacters,...(isExcel?{sheetName,rowNumber}:{}),importedAt:now()};prepared.push(project);if(!isExcel)context.fileHashes.add(file.sha256);if(numberKey)context.patentNumbers.add(numberKey);
        }
        // Re-check against the current database immediately before the
        // synchronous commit. Two coworkers may have previewed the same files
        // at the same time; a stale preview must not create duplicate assets.
        const latest=patentImportContext();
        for(const project of prepared){
          const file=store.file(project.fileId),numberKey=patentKey(project.patentNumber),isExcel=project.importSource.mode==='excel';
          if(numberKey && latest.patentNumbers.has(numberKey))throw new AppError(`专利号 ${project.patentNumber} 已在资产库中`);
          if(isExcel){const rowKey=`${file.sha256}:${project.importSource.sheetName}:${project.importSource.rowNumber}`;if(latest.spreadsheetRows.has(rowKey))throw new AppError(`${file.name} 的工作表行已导入`);latest.spreadsheetRows.add(rowKey);}
          else {if(latest.fileHashes.has(file.sha256))throw new AppError(`${file.name} 与资产库中的文件重复`);latest.fileHashes.add(file.sha256);}
          if(numberKey)latest.patentNumbers.add(numberKey);
        }
        for(const project of prepared){store.saveProject(project);indexPatent(store,project);}
        return json(res,{created:prepared.map(project=>({id:project.id,title:project.title,patentNumber:project.patentNumber,fileName:project.importSource.fileName}))},201);
      }
      if(req.method==='POST' && path==='/api/projects'){
        const input=await body(req),importRequestId=String(input.importRequestId || '').trim();
        if(importRequestId && !/^[a-z0-9-]{8,100}$/i.test(importRequestId))throw new AppError('导入请求标识无效，请刷新后重试');
        if(importRequestId){const existing=store.projects().find(project=>project.importRequestId===importRequestId);if(existing)return json(res,enrich(existing));}
        if(input.fileId)store.file(input.fileId);const preparedClaims=preparedClaimInput(input.claimText),sourceUrl=safeURL(input.claimSourceUrl);
        const project=newProject({...input,claimText:preparedClaims.text}),context=patentImportContext(),numberKey=patentKey(project.patentNumber);if(numberKey && context.patentNumbers.has(numberKey))throw new AppError(`发现重复专利资产：专利号 ${project.patentNumber} 已在资产库中。不建议重复添加，请直接使用已有资产`,409);
        const duplicateClaims=store.projects().find(existing=>!existing.isDemo && normalize(existing.claimText)===normalize(project.claimText));
        if(duplicateClaims)throw new AppError(`发现重复专利资产：本次权利要求正文与“${duplicateClaims.patentNumber || duplicateClaims.title}”完全相同。不建议重复添加，请直接使用已有资产`,409);
        if(project.fileId && context.fileHashes.has(store.file(project.fileId).sha256))throw new AppError('发现重复专利资产：这份专利文件已在资产库中。不建议重复添加，请直接使用已有资产',409);
        if(preparedClaims.text!==preparedClaims.original)project.claimSourceText=preparedClaims.original;
        if(importRequestId)project.importRequestId=importRequestId;
        project.importSource={mode:project.fileId?'claims_file':'manual_copy',claimOnly:true,sourceUrl,claimCount:preparedClaims.count,rawCharacters:preparedClaims.original.length,storedCharacters:preparedClaims.text.length,removedLines:preparedClaims.removedLines,removedCharacters:preparedClaims.removedCharacters,importedAt:now()};
        return json(res,enrich(store.saveProject(project)),201);
      }
      if(req.method==='POST' && path==='/api/demo')return json(res,enrich(store.saveProject(createDemo())),201);
      if(req.method==='GET' && path==='/api/settings')return json(res,settings.publicView());
      if(req.method==='POST' && path==='/api/settings')return json(res,settings.save(await body(req)));
      if(req.method==='POST' && path==='/api/settings/test-and-save'){
        const input=await body(req),prepared=settings.prepareBatch([input]),candidate=prepared.configs[0];
        await testModelConnection(candidate);
        const view=settings.commitPrepared(prepared,[candidate.provider]);
        return json(res,{message:`${MODEL_PROVIDERS[candidate.provider].label} 测试成功，已保存为可用配置`,verifiedAt:view.providerProfiles[candidate.provider].verifiedAt,settings:view});
      }
      if(req.method==='POST' && path==='/api/settings/test-agent-routing'){
        const input=await body(req),profiles=Array.isArray(input.profiles)?input.profiles:[];
        if(!profiles.length || profiles.length>2)throw new AppError('请提交初筛与复核 Agent 的配置');
        const submitterProvider=String(input.submitterProvider || ''),reviewerProvider=String(input.reviewerProvider || '');
        const unique=[];for(const profile of profiles){const provider=String(profile?.provider || '');if(!unique.some(item=>item.provider===provider))unique.push({...profile,submitterProvider,reviewerProvider,tavilyKey:input.tavilyKey || '',clearTavilyKey:input.clearTavilyKey===true});}
        if(!unique.some(item=>item.provider===submitterProvider) || !unique.some(item=>item.provider===reviewerProvider))throw new AppError('双 Agent 配置与所选服务商不一致');
        const prepared=settings.prepareBatch(unique),testable=prepared.configs.filter((_,index)=>unique[index].clearApiKey!==true);
        await Promise.all(testable.map(testModelConnection));
        const view=settings.commitPrepared(prepared,testable.map(config=>config.provider));
        return json(res,{message:`双 Agent 配置已验证并保存；本次调用 ${testable.length} 次模型 API`,settings:view});
      }
      if(req.method==='POST' && path==='/api/settings/test'){
        await body(req);
        const current=settings.get();
        await testModelConnection(current);
        const view=settings.recordTest('model',current.provider);
        return json(res,{message:'模型测试成功：接口、密钥和 JSON 输出均可用',verifiedAt:view.connectionTests.modelVerifiedAt});
      }
      if(req.method==='POST' && path==='/api/settings/test-search-and-save'){
        const input=await body(req),prepared=settings.prepareBatch([input]),candidate=prepared.configs[0];
        await new SearchClient(candidate.tavilyKey).search('AI Patent Trace connectivity test',{maxResults:1,searchDepth:'basic'});
        const view=settings.commitPrepared(prepared,[],true);
        return json(res,{message:'Tavily 测试成功，搜索密钥已安全保存（本次消耗 1 Credit）',verifiedAt:view.connectionTests.searchVerifiedAt,settings:view});
      }
      if(req.method==='POST' && path==='/api/settings/test-search'){
        await body(req);
        const current=settings.get();
        await new SearchClient(current.tavilyKey).search('AI Patent Trace connectivity test',{maxResults:1,searchDepth:'basic'});
        const view=settings.recordTest('search');
        return json(res,{message:'Tavily 测试成功：搜索接口和密钥可用（本次消耗 1 Credit）',verifiedAt:view.connectionTests.searchVerifiedAt});
      }
      if(req.method==='POST' && path==='/api/settings/test-patsnap-and-save'){
        const input=await body(req),prepared=settings.preparePatentSource(input);
        const patentNumber=String(input.patentNumber || store.projects().find(project=>!project.isDemo && /^[A-Z]{2}\d{6,16}[A-Z]\d?$/i.test(String(project.patentNumber || '').replace(/[ .-]/g,'')))?.patentNumber || '').trim();
        if(!patentNumber)throw new AppError('请先导入一件带公开（公告）号的专利，再测试智慧芽接口');
        await patsnapFactory(prepared.apiKey).claims([patentNumber]);
        const view=settings.commitPatentSource(prepared);
        return json(res,{message:`智慧芽连接成功，已读取 ${patentNumber} 的完整权利要求并安全保存 API Key`,verifiedAt:view.patentSource.verifiedAt,settings:view});
      }
      if(req.method==='POST' && path==='/api/import')return json(res,await importDocument(await body(req),directory,store));
      if(req.method==='POST' && path==='/api/extract-url'){
        const input=await body(req), url=safeURL(input.url,true), c=settings.get();
        if(!c.tavilyKey)throw new AppError('网页提取需要 Tavily 密钥，也可直接粘贴或导入资料正文');
        const output=await postJSON('https://api.tavily.com/extract',c.tavilyKey,{urls:[url],format:'text',extract_depth:'basic'},undefined,60000);
        const doc=output.results?.[0];
        if(!doc?.raw_content)throw new AppError('未能提取该网页，请直接粘贴或上传资料');
        return json(res,{text:doc.raw_content.slice(0,60000),url:doc.url || url,kind:'web_extract'});
      }
      const fileMatch=path.match(/^\/api\/files\/([a-f0-9-]+)$/);
      if(req.method==='GET' && fileMatch){const f=store.file(fileMatch[1]);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`});return res.end(await fileBytes(directory,f.id));}
      const runMatch=path.match(/^\/api\/runs\/([a-f0-9-]+)(\/cancel)?$/);
      if(runMatch){if(req.method==='GET')return json(res,store.run(runMatch[1]));if(req.method==='POST' && runMatch[2]){await body(req);return json(res,agent.cancel(runMatch[1]));}}
      const match=path.match(/^\/api\/projects\/([a-f0-9-]+)(?:\/(.*))?$/);
      if(match) {
        let p=store.project(match[1]);const action=match[2] || '';
        if(req.method==='GET' && !action)return json(res,enrich(p));
        if(req.method==='GET' && action==='export') {
          const format=url.searchParams.get('format') || 'md';
          if(!['md','json','csv'].includes(format))throw new AppError('不支持的导出格式');
          const content=format==='md'?markdownReport(p):format==='csv'?csvReport(p):JSON.stringify({...p,runs:store.runs(p.id)},null,2);
          res.writeHead(200,{'Content-Type':format==='json'?'application/json; charset=utf-8':format==='csv'?'text/csv; charset=utf-8':'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="patent-trace-${p.id.slice(0,8)}.${format}"`});return res.end(content);
        }
        if(req.method==='POST' && action==='sync-patsnap'){
          const input=await body(req);assertScannerIdle();p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);
          if(p.isDemo)throw new AppError('演示专利不能从智慧芽更新');
          if(!p.patentNumber)throw new AppError('这件资产缺少公开（公告）号，请先补充专利号');
          const sourceConfig=settings.patentSource();if(!sourceConfig.apiKey)throw new AppError('请先在连接设置中配置并测试智慧芽开放平台 API Key');
          const modelConfig=settings.get(settings.get().agentRouting?.submitterProvider);if(!modelConfig.apiKey || !modelConfig.model)throw new AppError('请先配置初筛 Agent；自动取数后将立即调用它拆解权利要求');
          if(agent.busy())throw new AppError('已有拆解、分析或批量任务运行中，请稍后重试',409);
          const fetched=(await patsnapFactory(sourceConfig.apiKey).claims([p.patentNumber]))[0],claims=preparedClaimInput(fetched.claimText),changed=normalize(claims.text)!==normalize(p.claimText);
          if(changed){
            archiveMappings(p,'智慧芽 API 自动同步权利要求');
            p.claimTextHistory=[...(p.claimTextHistory || []),{archivedAt:now(),reason:'智慧芽 API 自动同步前的版本',claimText:p.claimText,claims:p.claims,claimsApproved:p.claimsApproved,claimsApprovedAt:p.claimsApprovedAt || null,claimsApprovedBy:p.claimsApprovedBy || '',importSource:p.importSource || null}].slice(-10);
            p.claimText=claims.text;if(claims.text!==claims.original)p.claimSourceText=claims.original;else delete p.claimSourceText;
            p.claims=[];resetClaimsApproval(p);p.searchPlan=[];
            if((!p.title || p.title===`专利 ${p.patentNumber}`) && fetched.title)p.title=fetched.title;
            p.importSource={mode:'patsnap_api',claimOnly:true,sourceUrl:fetched.sourceUrl || PATSNAP_PATENT_INFO_URL,apiEndpoint:fetched.apiEndpoint || PATSNAP_PATENT_INFO_URL,sourceFileId:null,fileName:'',fileSha256:'',sheetName:'',rowNumber:null,
              claimCount:claims.count,rawCharacters:claims.original.length,storedCharacters:claims.text.length,removedLines:claims.removedLines,removedCharacters:claims.removedCharacters,importedAt:now()};
            p=store.saveProject(p);indexPatent(store,p);
          }
          const progress=claimProgress(p);
          if(progress.needsSelection)return json(res,{project:enrich(p),run:null,changed,message:'智慧芽已返回多套权利要求，请先选择要拆解的一套'},200);
          if(!changed && progress.complete && input.forceParse!==true)return json(res,{project:enrich(p),run:null,changed:false,message:'智慧芽权利要求与当前版本一致，现有拆解完整，未重复调用模型'},200);
          const run=agent.start(p.id,'parse');return json(res,{project:enrich(store.project(p.id)),run,changed,message:changed?'已从智慧芽更新完整权利要求，拆解任务已启动':'权利要求没有变化，未完成的拆解已继续'},202);
        }
        if(req.method==='POST' && action==='runs'){const input=await body(req);return json(res,agent.start(p.id,input.kind),202);}
        if(req.method==='POST' && action==='approve-claims'){
          const input=await body(req);assertScannerIdle();p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);if(p.isDemo)throw new AppError('演示资料不需要人工确认拆解');
          const approved=input.approved!==false,rematch=String(input.rematch || 'none');if(!['none','full'].includes(rematch))throw new AppError('匹配方式无效');if(!approved && rematch!=='none')throw new AppError('撤销确认时不能启动全量匹配');
          if(approved){
            const claims=validateClaims(p.claims,p.claimText),incomplete=claims.filter(claim=>claim.coverageWarning);
            if(incomplete.length)throw new AppError(`还有 ${incomplete.length} 项权利要求存在未覆盖原文，请先编辑拆解并补全技术限定`);
            p.claims=claims;p.claimsApproved=true;p.claimsApprovedAt=now();p.claimsApprovedBy=session?.username || '本地用户';
          } else resetClaimsApproval(p);
          const saved=store.saveProject(p);indexPatent(store,saved);const matching=approved && rematch==='full'?await fullPortfolioRematch():{mode:'none'};return json(res,{...enrich(saved),matching});
        }
        if(req.method==='POST' && action==='reextract-claims'){
          await body(req);assertScannerIdle();p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);const startedAt=p.updatedAt;
          if(!p.fileId)throw new AppError('这件专利没有保存原始文件，请直接编辑权利要求原文');
          const file=store.file(p.fileId);if(file.type!=='application/pdf')throw new AppError('只有原始 PDF 可以重新提取；Excel 或文本导入请直接编辑原文');
          const extracted=await extractPDFText(join(directory,'files',`${p.fileId}.blob`)),claims=extractClaims(extracted);
          if(!claims.text || claims.text.length<15)throw new AppError('原始 PDF 中未识别到权利要求章节，请直接粘贴权利要求原文');
          if(claims.text.length>60000)throw new AppError('重新提取的权利要求超过 60,000 字符，请先清理原文');
          const candidates=claimSetCandidates(claims.text);if(!candidates.length)throw new AppError('没有识别出从“1”开始的权利要求，请直接粘贴权利要求原文');
          const latest=store.project(match[1]);store.assertIdle(latest.id);if(latest.updatedAt!==startedAt)throw new AppError('重新提取期间该专利已被其他同事更新，请刷新后重试',409);p=latest;
          if(normalize(claims.text)===normalize(p.claimText))return json(res,{...enrich(p),reextracted:false});
          if(p.mappings.length)archiveMappings(p,'从原始 PDF 重新提取权利要求');
          p.claimTextHistory=[...(p.claimTextHistory || []),{archivedAt:now(),reason:'从原始 PDF 重新提取前的文本',claimText:p.claimText}].slice(-5);
          p.claimText=claims.text;p.claimSourceText=claims.text;p.claims=[];resetClaimsApproval(p);p.searchPlan=[];p.importSource={...(p.importSource || {}),reextractedAt:now()};
          const saved=store.saveProject(p);indexPatent(store,saved);return json(res,{...enrich(saved),reextracted:true});
        }
        if(req.method==='POST' && action==='select-claim-set'){
          const input=await body(req);assertScannerIdle();p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);if(p.isDemo)throw new AppError('演示资料不能切换权利要求版本');
          const candidates=claimSetCandidates(p.claimText),selected=candidates.find(item=>item.id===String(input.candidateId || ''));
          if(candidates.length<2)throw new AppError('当前内容只有一套权利要求，不需要选择');
          if(!selected)throw new AppError('这个候选内容已经变化，请刷新页面后重新选择',409);
          splitPatentClaims(selected.text);archiveMappings(p,'选择一套权利要求原文');
          p.claimSourceText ||= p.claimText;p.claimTextHistory=[...(p.claimTextHistory || []),{archivedAt:now(),reason:'选择权利要求版本前的完整提取文本',claimText:p.claimText}].slice(-5);
          p.claimText=selected.text;p.claims=[];resetClaimsApproval(p);p.searchPlan=[];p.importSource={...(p.importSource || {}),claimSetSelectedAt:now(),claimSetLanguage:selected.language};
          const saved=store.saveProject(p);indexPatent(store,saved);return json(res,enrich(saved));
        }
        if(req.method==='PATCH' && !action) {
          const input=await body(req);p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);
          const preparedEdit=input.claimText!==undefined?preparedClaimInput(input.claimText):null,claimTextChanged=Boolean(preparedEdit && preparedEdit.text!==p.claimText);
          if(claimTextChanged)assertScannerIdle();
          if(p.isDemo && claimTextChanged)throw new AppError('演示权利要求是固定样本，请新建真实项目');
          let claimsChanged=false,claimEditSummary=null;
          if(claimTextChanged){claimEditSummary=reconcileClaimText(p,preparedEdit.text,'手工修改权利要求原文');if(preparedEdit.text!==preparedEdit.original)p.claimSourceText=preparedEdit.original;else delete p.claimSourceText;p.importSource={...(p.importSource || {}),mode:'manual_copy',claimOnly:true,claimCount:preparedEdit.count,rawCharacters:preparedEdit.original.length,storedCharacters:preparedEdit.text.length,removedLines:preparedEdit.removedLines,removedCharacters:preparedEdit.removedCharacters,editedAt:now()};claimsChanged=true;}
          if(input.title!==undefined)p.title=required(input.title,'项目名称',160);
          if(input.reviewTheme!==undefined){if(input.reviewTheme && !PATENT_THEMES.includes(input.reviewTheme))throw new AppError('专利主题无效');p.reviewTheme=input.reviewTheme || '';}
          if(input.reviewOwner!==undefined)p.reviewOwner=String(input.reviewOwner || '').trim().slice(0,80);
          if(input.legalStatus!==undefined){if(!['unverified','user_verified_active','user_verified_inactive','needs_review'].includes(input.legalStatus))throw new AppError('法律状态取值无效');p.legalStatus=input.legalStatus;}
          if(input.legalNote!==undefined)p.legalNote=String(input.legalNote).slice(0,5000);
          if(p.legalStatus!=='unverified' && !p.legalNote.trim())throw new AppError('请记录核查来源、日期与适用期间');
          if(input.legalStatus!==undefined)p.legalCheckedAt=now();
          if(input.claimsApproved!==undefined)throw new AppError('请使用“确认拆解无误并启用”按钮更新核对状态');
          const saved=store.saveProject(p);if(claimsChanged)indexPatent(store,saved);return json(res,{...enrich(saved),claimEditSummary});
        }
        if(req.method==='POST' && action==='claims'){
          const input=await body(req);assertScannerIdle();p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);if(p.isDemo)throw new AppError('演示资料是固定样本，请新建项目导入自己的资料');const claims=validateClaims(input.claims,p.claimText);archiveMappings(p,'人工编辑技术特征');p.claims=claims;resetClaimsApproval(p);const saved=store.saveProject(p);indexPatent(store,saved);return json(res,enrich(saved));
        }
        if(req.method==='POST' && action==='products') {
          const input=await body(req);p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);if(p.isDemo)throw new AppError('演示资料是固定样本，请新建项目导入自己的资料');
          if(p.products.length>=6)throw new AppError('首版每个项目最多 6 款产品，请按调查范围拆分项目');if(input.fileId)store.file(input.fileId);
          const scope=store.scope(), target=input.targetCompanyId && scope.targetCompanies.find(company=>company.id===input.targetCompanyId);
          if(input.targetCompanyId && !target)throw new AppError('所选目标厂商不存在，请刷新后重试');
          const s=source({title:input.sourceTitle || '用户导入的产品资料',text:input.text,url:input.url,locator:input.locator,fileId:input.fileId,kind:input.kind==='web_extract'?'web_extract':'user_document'});
          p.products.push({id:id(),name:required(input.name,'产品名称',200),company:target?.name || required(input.company,'公司名称',200),targetCompanyId:target?.id || matchTargetCompany(input.company,scope.targetCompanies)?.id || null,model:required(input.model,'产品型号',200),version:String(input.version || '待核实').slice(0,100),
            market:p.jurisdiction,url:s.url,identityStatus:'unverified',sources:[s],createdAt:now()});
          return json(res,enrich(store.saveProject(p)),201);
        }
        const productMatch=action.match(/^products\/([a-f0-9-]+)(?:\/(sources|identity))?$/);
        if(req.method==='POST' && productMatch) {
          const input=await body(req);p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);if(p.isDemo && productMatch[2]==='sources')throw new AppError('演示资料是固定样本，请新建项目导入自己的资料');
          const product=p.products.find(x=>x.id===productMatch[1]);if(!product)throw new AppError('产品不存在',404);
          if(productMatch[2]==='sources'){
            if(product.sources.length>=8)throw new AppError('每款产品最多 8 份资料');
            if(input.fileId)store.file(input.fileId);
            product.sources.push(source({title:input.title,text:input.text,url:input.url,locator:input.locator,fileId:input.fileId,kind:'user_document'}));
            archiveMappings(p,'补充新产品资料',product.id);
          } else if(productMatch[2]==='identity')product.identityStatus=input.confirmed?'confirmed':'unverified';
          else throw new AppError('未知操作',404);
          return json(res,enrich(store.saveProject(p)));
        }
        if(req.method==='POST' && action==='reviews') {
          const input=await body(req);p=store.project(match[1]);store.assertIdle(p.id);assertProjectVersion(req,p);const row=p.mappings.find(m=>m.id===input.mappingId);
          if(!row)throw new AppError('比对记录不存在',404);
          if(!STATUSES.includes(input.status))throw new AppError('判断状态无效');
          if(input.status!=='unknown' && !row.evidence.length)throw new AppError('该特征没有有效引用，请先补充产品资料并重新分析');
          const product=p.products.find(x=>x.id===row.productId);
          if(input.status!=='unknown' && row.evidence.length && row.evidence.every(e=>product.sources.find(s=>s.id===e.sourceId)?.kind==='standard_reference'))throw new AppError('标准文档不能单独证明产品实现，请补充该型号的技术资料');
          if(['direct','contradictory'].includes(input.status) && row.evidence.every(e=>product.sources.find(s=>s.id===e.sourceId)?.kind==='search_excerpt'))throw new AppError('只有搜索摘要，请先补充完整原文证据');
          row.reviewHistory ||= [];if(row.review)row.reviewHistory.push(row.review);
          row.review={status:input.status,note:required(input.note,'复核依据',3000),reviewedAt:now()};
          return json(res,enrich(store.saveProject(p)));
        }
      }
      if(req.method==='GET' && ['/', '/app.js','/relevance.js','/theme.js','/history-success.js','/hierarchy-search.js','/intake-hierarchy.js','/review-workflow.js','/review-navigation.js','/styles.css','/font.css','/favicon.svg','/login','/login/','/login.js','/login.css','/public','/public/','/public-readonly.js','/public-readonly.css'].includes(path)) {
        const filename=path==='/'?'index.html':['/login','/login/'].includes(path)?'login.html':['/public','/public/'].includes(path)?'public-readonly.html':path.slice(1);
        const types={html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'};
        res.writeHead(200,{'Content-Type':`${types[filename.split('.').pop()]}; charset=utf-8`});return res.end(await readFile(join(ROOT,'public',filename)));
      }
      throw new AppError('找不到该资源',404);
    }catch(error){
      if(!res.headersSent)json(res,{error:error instanceof AppError?error.message:'请求处理失败，请稍后重试'},error.status || 500);
      else res.end();
    }
  });
  server.on('close',()=>{agent.close();scanner.close();});
  return {server,store,agent,scanner,settings,token};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.PORT || 4317),bindHost=String(process.env.PATENT_TRACE_HOST || '127.0.0.1').trim(),accessUsername=String(process.env.PATENT_TRACE_ACCESS_USERNAME || 'team').trim(),accessPassword=String(process.env.PATENT_TRACE_ACCESS_PASSWORD || ''),publicAdmin=process.env.PATENT_TRACE_PUBLIC_ADMIN==='1',sessionHours=Number(process.env.PATENT_TRACE_SESSION_HOURS || 12);
  if(!Number.isInteger(port) || port<1024 || port>65535)throw new Error('PORT must be between 1024 and 65535');
  const localOnly=['127.0.0.1','localhost','::1'].includes(bindHost.toLocaleLowerCase());if(!localOnly && !publicAdmin && (accessUsername.length<2 || accessPassword.length<12))throw new Error('共享模式必须设置 PATENT_TRACE_ACCESS_USERNAME 和至少 12 位的 PATENT_TRACE_ACCESS_PASSWORD，或显式启用 PATENT_TRACE_PUBLIC_ADMIN=1');
  const lanAddresses=[...new Set(Object.values(networkInterfaces()).flat().filter(address=>address && address.family==='IPv4' && !address.internal).map(address=>address.address))],configuredHosts=String(process.env.PATENT_TRACE_ALLOWED_HOSTS || '').split(',').map(value=>value.trim().toLocaleLowerCase()).filter(Boolean),hostnames=[...(localOnly?[]:[bindHost==='0.0.0.0'?'':bindHost,systemHostname(),`${systemHostname().replace(/\.local$/i,'')}.local`,...lanAddresses].filter(Boolean)),...configuredHosts];
  const app=createApp({allowedHostnames:hostnames,accessUsername,accessPassword,publicAdmin,sessionHours,scannerOptions:{autoStart:process.env.PATENT_SCAN_SCHEDULER!=='off'}});
  app.server.listen(port,bindHost,()=>{const urls=localOnly?[`http://127.0.0.1:${port}`]:(bindHost==='0.0.0.0'?lanAddresses.map(address=>`http://${address}:${port}`):[`http://${bindHost}:${port}`]),accessLabel=localOnly?'仅本机访问':publicAdmin?'团队公开协作模式：所有访客均可操作':'共享访问已启用并受密码保护';console.log(`\n  AI Patent Trace\n  ${urls.join('\n  ')}\n  ${accessLabel}；数据保存在本机 data/ 目录。按 Ctrl+C 停止。\n`);});
  app.server.on('error',error=>{console.error(error.code==='EADDRINUSE'?`端口 ${port} 已被占用，请更换 PORT 或打开现有应用。`:'本地服务启动失败。');process.exitCode=1;});
}
