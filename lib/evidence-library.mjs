import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { now } from './domain.mjs';

const LIBRARY_DIRECTORY='evidence-library';

const safeSegment=(value,fallback='untitled')=>{
  const cleaned=String(value || '').normalize('NFKC').replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g,'_').replace(/\s+/g,' ').trim().replace(/[. ]+$/g,'').slice(0,100);
  return cleaned || fallback;
};
const ensureDirectory=path=>{mkdirSync(path,{recursive:true,mode:0o700});chmodSync(path,0o700);};
const writeText=(path,value)=>{writeFileSync(path,String(value ?? ''),{encoding:'utf8',mode:0o600});chmodSync(path,0o600);};
const writeJSON=(path,value)=>{
  const temporary=`${path}.tmp`;
  writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{encoding:'utf8',mode:0o600});chmodSync(temporary,0o600);renameSync(temporary,path);chmodSync(path,0o600);
};
const readJSON=(path,fallback)=>{try{return JSON.parse(readFileSync(path,'utf8'));}catch{return fallback;}};

const projectFor=(store,candidate)=>{
  try{const project=store.project(candidate.projectId);return {projectId:project.id,patentNumber:project.patentNumber || candidate.patentNumber || '',title:project.title || candidate.title || ''};}
  catch{return {projectId:candidate.projectId,patentNumber:candidate.patentNumber || '',title:candidate.title || ''};}
};
const patentDirectoryName=patent=>`${safeSegment(patent.patentNumber || patent.title,'patent')}_${safeSegment(String(patent.projectId || '').slice(0,8),'unknown')}`;
const libraryRoot=store=>join(store.directory,LIBRARY_DIRECTORY);

function updateCatalog(store,patent,directoryName,index){
  const root=libraryRoot(store),path=join(root,'catalog.json'),catalog=readJSON(path,{schemaVersion:1,updatedAt:null,patents:[]});
  const entry={projectId:patent.projectId,patentNumber:patent.patentNumber,title:patent.title,directory:directoryName,clueCount:index.clues.length,updatedAt:index.updatedAt};
  const position=catalog.patents.findIndex(item=>item.projectId===patent.projectId);
  if(position>=0)catalog.patents[position]=entry;else catalog.patents.push(entry);
  catalog.patents.sort((a,b)=>String(a.patentNumber || a.title).localeCompare(String(b.patentNumber || b.title),'zh-CN'));
  catalog.updatedAt=now();writeJSON(path,catalog);
}

function patentReadme(patent,index){
  const lines=[`# ${patent.patentNumber || patent.title || '候选专利'} · 潜在线索档案`,'',`- 专利名称：${patent.title || '待补充'}`,`- 专利号：${patent.patentNumber || '待补充'}`,`- 项目 ID：${patent.projectId}`,`- 线索数量：${index.clues.length}`,`- 最近更新：${index.updatedAt}`,'','> 本目录是 AI 辅助调查工作底稿，不构成专利侵权法律结论。正文和链接应由人工复核。','','## 线索索引',''];
  for(const clue of index.clues)lines.push(`- ${clue.capturedAt || clue.savedAt} · ${clue.sourceType || '公开资料'} · ${clue.title || '未命名资料'} · ${clue.riskTier || '本地候选'} · \`${clue.directory}\``);
  return lines.join('\n')+'\n';
}

function saveClue(store,patent,clue,files={}){
  const root=libraryRoot(store);ensureDirectory(root);
  const directoryName=patentDirectoryName(patent),patentDirectory=join(root,directoryName),cluesDirectory=join(patentDirectory,'clues'),clueDirectory=join(cluesDirectory,clue.directory);
  ensureDirectory(patentDirectory);ensureDirectory(cluesDirectory);ensureDirectory(clueDirectory);
  writeText(join(clueDirectory,'content.txt'),files.text || '');
  writeText(join(clueDirectory,'source-link.txt'),files.url?`${files.url}\n`:'');
  writeJSON(join(clueDirectory,'metadata.json'),files.metadata || {});
  if(files.assessments)writeJSON(join(clueDirectory,'agent-assessments.json'),files.assessments);
  if(files.screening)writeJSON(join(clueDirectory,'patent-screening.json'),files.screening);
  if(files.humanReview)writeJSON(join(clueDirectory,'human-review.json'),files.humanReview);
  if(files.originalFile?.id && /^[a-f0-9-]{20,}$/i.test(files.originalFile.id)){
    const source=join(store.directory,'files',`${files.originalFile.id}.blob`);
    if(existsSync(source)){
      const extension=extname(files.originalFile.name || '').toLowerCase().replace(/[^.a-z0-9]/g,'').slice(0,10),target=join(clueDirectory,`original-upload${extension || '.blob'}`);
      if(!existsSync(target))copyFileSync(source,target);chmodSync(target,0o600);
    }
  }
  const indexPath=join(patentDirectory,'index.json'),index=readJSON(indexPath,{schemaVersion:1,patent,updatedAt:null,clues:[]});
  index.patent=patent;const position=index.clues.findIndex(item=>item.id===clue.id);
  if(position>=0)index.clues[position]=clue;else index.clues.push(clue);
  index.clues.sort((a,b)=>String(b.capturedAt || b.savedAt).localeCompare(String(a.capturedAt || a.savedAt)));
  index.updatedAt=now();writeJSON(indexPath,index);writeText(join(patentDirectory,'README.md'),patentReadme(patent,index));updateCatalog(store,patent,directoryName,index);
  return {projectId:patent.projectId,patentNumber:patent.patentNumber,directory:join(LIBRARY_DIRECTORY,directoryName),clueDirectory:join(LIBRARY_DIRECTORY,directoryName,'clues',clue.directory)};
}

export function archiveEvidenceCase(store,evidence){
  if(!evidence?.snapshots?.length)return [];
  const candidateMap=new Map((evidence.candidates || []).filter(candidate=>candidate.projectId).map(candidate=>[candidate.projectId,candidate]));
  const assessedProjectIds=[...(evidence.consensus?.patentProjectIds || []),...(evidence.assessments || []).flatMap(assessment=>assessment.patentProjectIds || [])];
  for(const projectId of assessedProjectIds)if(projectId && !candidateMap.has(projectId))candidateMap.set(projectId,{projectId});
  const candidates=[...candidateMap.values()],saved=[];
  for(const candidate of candidates){
    const patent=projectFor(store,candidate);
    for(const snapshot of evidence.snapshots){
      const directory=`scan_${safeSegment(String(evidence.id).slice(0,8),'case')}_${safeSegment(String(snapshot.sha256).slice(0,12),'snapshot')}`;
      const clue={id:`scan:${evidence.id}:${snapshot.sha256}`,kind:'agent_scan',evidenceCaseId:evidence.id,scanItemId:evidence.scanItemId,title:snapshot.title || evidence.title,url:snapshot.url || '',sourceType:snapshot.sourceType || 'other',company:snapshot.company || '',riskTier:evidence.consensus?.tier || '',capturedAt:snapshot.capturedAt || evidence.createdAt,savedAt:now(),sha256:snapshot.sha256,directory};
      const metadata={schemaVersion:1,archiveType:'AI Patent Trace Agent 扫描线索',legalConclusion:false,patent,evidenceCaseId:evidence.id,scanItemId:evidence.scanItemId,currentSuspicious:Boolean(evidence.currentSuspicious),source:{title:snapshot.title,url:snapshot.url,canonicalUrl:snapshot.canonicalUrl,domain:snapshot.domain,kind:snapshot.kind,fileId:snapshot.fileId || null,fileName:snapshot.fileName || '',sourceType:snapshot.sourceType,lane:snapshot.lane,query:snapshot.query,targetCompanyId:snapshot.targetCompanyId,company:snapshot.company,inScope:snapshot.inScope,publishedDate:snapshot.publishedDate,capturedAt:snapshot.capturedAt,firstSeenAt:snapshot.firstSeenAt,lastSeenAt:snapshot.lastSeenAt,sha256:snapshot.sha256},candidate,consensus:evidence.consensus || null,savedAt:clue.savedAt};
      let originalFile=null;if(snapshot.fileId)try{originalFile=store.file(snapshot.fileId);}catch{/* Retain text even if an old upload is unavailable. */}
      if(originalFile)metadata.originalUpload={name:originalFile.name,type:originalFile.type,size:originalFile.size,sha256:originalFile.sha256};
      const relationReview=evidence.patentReviews?.[patent.projectId] || store.evidenceRelationReview?.(evidence.id,patent.projectId);
      saved.push(saveClue(store,patent,clue,{text:snapshot.text,url:snapshot.url,metadata,originalFile,assessments:evidence.assessments || [],humanReview:{projectId:patent.projectId,current:relationReview?.humanReview || null,history:relationReview?.reviewHistory || []}}));
    }
  }
  return saved;
}

export function archiveEvidenceDocument(store,document){
  if(!document?.text && document?.scanItemId)try{document={...document,text:store.scanItem(document.scanItemId).text};}catch{/* Preserve the record even if a legacy scan snapshot is unavailable. */}
  const candidates=(document?.screening || []).filter(candidate=>candidate.projectId && ['candidate','attached'].includes(candidate.status)),saved=[];
  for(const candidate of candidates){
    const patent=projectFor(store,candidate),directory=`document_${safeSegment(String(document.id).slice(0,8),'document')}_${safeSegment(String(document.sha256).slice(0,12),'snapshot')}`;
    const clue={id:`document:${document.id}:${document.sha256}`,kind:'manual_document',evidenceDocumentId:document.id,title:document.title,url:document.url || '',sourceType:document.documentType || 'other',company:document.company || '',riskTier:candidate.status==='attached'?'已关联':'本地候选',capturedAt:document.capturedAt,savedAt:now(),sha256:document.sha256,directory};
    const metadata={schemaVersion:1,archiveType:'导入的潜在线索资料',legalConclusion:false,patent,evidenceDocumentId:document.id,scanItemId:document.scanItemId || null,intakeStatus:document.intakeStatus || ((document.attachments || []).length?'accepted':'pending'),source:{title:document.title,documentType:document.documentType,company:document.company,productName:document.productName,model:document.model,version:document.version,market:document.market,url:document.url,locator:document.locator,capturedAt:document.capturedAt,sha256:document.sha256,fileId:document.fileId || null},candidate,attachments:document.attachments || [],intakeHistory:document.intakeHistory || [],savedAt:clue.savedAt};
    let originalFile=null;if(document.fileId)try{originalFile=store.file(document.fileId);}catch{/* Keep the extracted text even when a legacy upload is missing. */}
    if(originalFile)metadata.originalUpload={name:originalFile.name,type:originalFile.type,size:originalFile.size,sha256:originalFile.sha256};
    saved.push(saveClue(store,patent,clue,{text:document.text,url:document.url,metadata,screening:document.screening || [],originalFile}));
  }
  return saved;
}

export function evidenceLibrarySummary(store){
  const root=libraryRoot(store),catalog=readJSON(join(root,'catalog.json'),{schemaVersion:1,updatedAt:null,patents:[]}),patents=catalog.patents || [];
  return {rootPath:root,relativePath:`data/${LIBRARY_DIRECTORY}`,patentCount:patents.length,clueCount:patents.reduce((total,patent)=>total+(Number(patent.clueCount) || 0),0),updatedAt:catalog.updatedAt || null,patents};
}

export function rebuildEvidenceLibrary(store){
  const root=libraryRoot(store);ensureDirectory(root);
  const catalogPath=join(root,'catalog.json');if(!existsSync(catalogPath))writeJSON(catalogPath,{schemaVersion:1,updatedAt:now(),patents:[]});
  const archived=[];
  for(const document of store.evidenceDocuments())archived.push(...archiveEvidenceDocument(store,document));
  for(const evidence of store.evidenceCases())archived.push(...archiveEvidenceCase(store,evidence));
  return {archived:archived.length,...evidenceLibrarySummary(store)};
}

export function ensureEvidenceLibrary(store){
  const existing=evidenceLibrarySummary(store);
  if(existing.updatedAt)return {archived:0,reused:true,...existing};
  return {reused:false,...rebuildEvidenceLibrary(store)};
}
