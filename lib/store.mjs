import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, now } from './domain.mjs';
import { evidenceCaseSummary } from './evidence-case.mjs';
import * as sqliteVec from 'sqlite-vec';

const shortList=(values,limit,length=160)=>(Array.isArray(values)?values:[]).slice(0,limit).map(value=>String(value).slice(0,length));
const compactAssessment=(assessment,includePatentIds=true)=>assessment?{tier:assessment.tier || '',submitterTier:assessment.submitterTier || '',decision:assessment.decision || '',reason:String(assessment.reason || '').slice(0,600),productName:String(assessment.productName || '').slice(0,160),model:String(assessment.model || '').slice(0,120),version:String(assessment.version || '').slice(0,120),...(includePatentIds?{patentProjectIds:(assessment.patentProjectIds || []).map(value=>String(value).slice(0,80))}:{}),quotes:shortList(assessment.quotes,1,700),provider:assessment.provider || '',modelName:String(assessment.modelName || '').slice(0,120),agentRole:assessment.agentRole || '',assessedAt:assessment.assessedAt || null}:null;
const patentTriageSummary=state=>{
  const triage=compactAssessment(state?.triage,false);
  if(triage?.provider==='dual_agent' && !triage.submitterTier){
    const submitter=(state.agentAssessments || []).filter(assessment=>assessment.agentRole==='submitter').at(-1);
    if(submitter)triage.submitterTier=submitter.tier || '';
  }
  return triage;
};
function assessmentNeedsReview(status,triage,assessments=[]){
  if(status==='ignored')return false;
  if(!triage || triage.reason==='本轮初筛没有在检索到的正文片段中找到可支持该专利的具体技术引文。')return true;
  const submitter=assessments.filter(row=>row.agentRole==='submitter').at(-1);
  if(!submitter)return true;
  if(!['high','medium'].includes(submitter.tier))return false;
  const submittedAt=Date.parse(submitter.assessedAt || '') || 0;
  return !assessments.some(row=>row.agentRole==='reviewer' && (Date.parse(row.assessedAt || '') || 0)>=submittedAt);
}
function scanItemSummary(item){
  const screening=(item.screening || []).filter(candidate=>candidate.status==='candidate').map(candidate=>({projectId:candidate.projectId || '',patentNumber:String(candidate.patentNumber || '').slice(0,120),title:String(candidate.title || '').slice(0,220),score:Number(candidate.score) || 0,priority:candidate.priority || '',status:'candidate',analysisLevel:candidate.analysisLevel || '',method:candidate.method || '',matchedFeatures:Number(candidate.matchedFeatures) || 0,totalFeatures:Number(candidate.totalFeatures) || 0,relationGroupCoverage:Number(candidate.relationGroupCoverage) || 0,signals:shortList(candidate.signals,3,140),matchedRelationGroups:shortList(candidate.matchedRelationGroups,6,120),matchedIndependentClaimNumbers:shortList(candidate.matchedIndependentClaimNumbers,12,30),matchedDependentClaimNumbers:shortList(candidate.matchedDependentClaimNumbers,12,30),passages:(candidate.passages || []).slice(0,1).map(passage=>({section:String(passage.section || '').slice(0,180),similarity:Number(passage.similarity) || 0,matchedLabels:shortList(passage.matchedLabels,4,120)}))})),patentStates={};
  for(const candidate of screening){const projectId=candidate.projectId,state=item.patentStates?.[projectId];if(!projectId)continue;patentStates[projectId]={status:state?.status || 'new',triage:patentTriageSummary(state),suspicious:Boolean(state?.suspicious),needsAgentReview:candidate.analysisLevel!=='claim_text' && assessmentNeedsReview(state?.status || 'new',state?.triage,state?.agentAssessments || []),lastAgentFailureAt:state?.lastAgentFailureAt || null};}
  const stateRows=Object.values(patentStates),needsAgentReview=stateRows.length?stateRows.some(state=>state.needsAgentReview):assessmentNeedsReview(item.status,item.triage,item.agentAssessments || []),quality=item.evidenceQuality?{accepted:item.evidenceQuality.accepted!==false,official:Boolean(item.evidenceQuality.official),score:Number(item.evidenceQuality.score) || 0,sourcePriority:item.evidenceQuality.sourcePriority || '',policyVersion:Number(item.evidenceQuality.policyVersion) || 0}:null;
  return {summaryVersion:5,id:item.id,title:item.title,url:item.url,domain:item.domain,kind:item.kind,fileId:item.fileId || null,fileName:item.fileName || '',sourceType:item.sourceType,lane:item.lane,targetCompanyId:item.targetCompanyId || null,company:item.company || '',inScope:Boolean(item.inScope),publishedDate:item.publishedDate || null,relevanceScore:item.relevanceScore || 0,evidenceQuality:quality,screening,patentStates,triage:compactAssessment(item.triage),agentAssessmentCount:(item.agentAssessments || []).length,needsAgentReview,suspicious:Boolean(item.suspicious),status:item.status || 'new',firstSeenAt:item.firstSeenAt,capturedAt:item.capturedAt,updatedAt:item.updatedAt,archive:item.archive?{copies:Number(item.archive.copies) || 0}:null,textPreview:String(item.text || '').slice(0,500)};
}

export class Store {
  constructor(directory) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.directory=directory;
    this.db = new DatabaseSync(join(directory,'patent-trace.sqlite'),{allowExtension:true});
    sqliteVec.load(this.db);this.db.enableLoadExtension(false);
    chmodSync(join(directory,'patent-trace.sqlite'),0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence_documents (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence_cases (id TEXT PRIMARY KEY, scan_item_id TEXT UNIQUE NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence_case_summaries (id TEXT PRIMARY KEY, scan_item_id TEXT UNIQUE NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence_relation_reviews (evidence_case_id TEXT NOT NULL, project_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (evidence_case_id,project_id)); CREATE INDEX IF NOT EXISTS evidence_relation_reviews_project ON evidence_relation_reviews(project_id); CREATE TABLE IF NOT EXISTS workspace_scope (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS monitoring_config (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS scan_runs (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS scan_items (id TEXT PRIMARY KEY, canonical_url TEXT UNIQUE NOT NULL, content_sha256 TEXT NOT NULL, body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS scan_items_sha256 ON scan_items(content_sha256); CREATE TABLE IF NOT EXISTS scan_item_summaries (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS vector_metadata (rowid INTEGER PRIMARY KEY, point_id TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL, feature_id TEXT NOT NULL, body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS vector_metadata_project ON vector_metadata(project_id); CREATE VIRTUAL TABLE IF NOT EXISTS patent_vectors USING vec0(embedding float[384]);`);
    const insertSummary=this.db.prepare('INSERT OR REPLACE INTO scan_item_summaries (id,body) VALUES (?,?)');
    const summaries=this.db.prepare('SELECT id,body FROM scan_item_summaries').all(),summaryById=new Map(summaries.map(row=>[row.id,row.body]));
    const sourceItem=this.db.prepare('SELECT body FROM scan_items WHERE id=?');
    for(const row of this.db.prepare('SELECT id FROM scan_items').all()){
      let current=null;try{current=summaryById.has(row.id)?JSON.parse(summaryById.get(row.id)):null;}catch{/* Rebuild malformed legacy summaries from the source record. */}
      if(current?.summaryVersion!==5)insertSummary.run(row.id,JSON.stringify(scanItemSummary(JSON.parse(sourceItem.get(row.id).body))));
    }
    const insertEvidenceSummary=this.db.prepare('INSERT OR REPLACE INTO evidence_case_summaries (id,scan_item_id,body) VALUES (?,?,?)'),caseSummaryById=new Map(this.db.prepare('SELECT id,body FROM evidence_case_summaries').all().map(row=>[row.id,row.body]));
    for(const row of this.db.prepare('SELECT id,scan_item_id,body FROM evidence_cases').iterate()){
      let current=null;try{current=caseSummaryById.has(row.id)?JSON.parse(caseSummaryById.get(row.id)):null;}catch{/* Rebuild malformed legacy summaries from the evidence package. */}
      if(current?.summaryVersion!==1){const summary=evidenceCaseSummary(JSON.parse(row.body));insertEvidenceSummary.run(row.id,row.scan_item_id,JSON.stringify(summary));}
    }
    for(const row of this.db.prepare('SELECT id, body FROM runs').all()) {
      const run=JSON.parse(row.body);
      if(['queued','running','cancelling'].includes(run.status)) {
        run.status='interrupted';run.finishedAt=now();run.error='服务重启，任务已中断。已完成的数据仍保留，可重新运行。';this.saveRun(run);
      }
    }
    for(const row of this.db.prepare('SELECT id, body FROM scan_runs').all()){
      const run=JSON.parse(row.body);if(['queued','running','cancelling'].includes(run.status)){run.status='interrupted';run.finishedAt=now();run.error='服务重启，公开扫描任务已中断；已保存的发现仍保留。';this.saveScanRun(run);}
    }
  }
  projects() { return this.db.prepare('SELECT body FROM projects').all().map(r=>JSON.parse(r.body)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)); }
  project(id) { const r=this.db.prepare('SELECT body FROM projects WHERE id=?').get(id); if(!r) throw new AppError('项目不存在',404); return JSON.parse(r.body); }
  saveProject(p) { const timestamp=now(),previous=Date.parse(p.updatedAt || '');p.updatedAt=Number.isFinite(previous) && timestamp<=p.updatedAt?new Date(previous+1).toISOString():timestamp;this.db.prepare('INSERT OR REPLACE INTO projects (id,body) VALUES (?,?)').run(p.id,JSON.stringify(p));return p; }
  runs(projectId) { return this.db.prepare('SELECT body FROM runs WHERE project_id=?').all(projectId).map(r=>JSON.parse(r.body)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)); }
  run(id) {const r=this.db.prepare('SELECT body FROM runs WHERE id=?').get(id);if(!r)throw new AppError('任务不存在',404);return JSON.parse(r.body);}
  saveRun(r) {this.db.prepare('INSERT OR REPLACE INTO runs (id,project_id,body) VALUES (?,?,?)').run(r.id,r.projectId,JSON.stringify(r));return r;}
  busy(id) {return this.runs(id).some(r=>['queued','running','cancelling'].includes(r.status));}
  assertIdle(id) {if(this.busy(id))throw new AppError('项目正在分析，请等待完成或先停止任务',409);}
  saveFile(f) {this.db.prepare('INSERT INTO files (id,body) VALUES (?,?)').run(f.id,JSON.stringify(f));return f;}
  file(id) {const r=this.db.prepare('SELECT body FROM files WHERE id=?').get(id);if(!r)throw new AppError('文件不存在',404);return JSON.parse(r.body);}
  evidenceDocuments() {return this.db.prepare('SELECT body FROM evidence_documents').all().map(r=>JSON.parse(r.body)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
  evidenceDocument(id) {const r=this.db.prepare('SELECT body FROM evidence_documents WHERE id=?').get(id);if(!r)throw new AppError('外部资料不存在',404);return JSON.parse(r.body);}
  saveEvidenceDocument(document) {document.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO evidence_documents (id,body) VALUES (?,?)').run(document.id,JSON.stringify(document));return document;}
  evidenceCases() {return this.db.prepare('SELECT body FROM evidence_cases').all().map(row=>JSON.parse(row.body)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
  evidenceCaseSummaries() {return this.db.prepare('SELECT body FROM evidence_case_summaries').all().map(row=>JSON.parse(row.body)).sort((a,b)=>String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));}
  evidenceCase(id) {const row=this.db.prepare('SELECT body FROM evidence_cases WHERE id=?').get(id);if(!row)throw new AppError('可疑证据包不存在',404);return JSON.parse(row.body);}
  evidenceCaseByScanItem(scanItemId) {const row=this.db.prepare('SELECT body FROM evidence_cases WHERE scan_item_id=?').get(scanItemId);return row?JSON.parse(row.body):null;}
  saveEvidenceCase(evidence) {evidence.updatedAt=now();const body=JSON.stringify(evidence),summary=JSON.stringify(evidenceCaseSummary(evidence));this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT OR REPLACE INTO evidence_cases (id,scan_item_id,body) VALUES (?,?,?)').run(evidence.id,evidence.scanItemId,body);this.db.prepare('INSERT OR REPLACE INTO evidence_case_summaries (id,scan_item_id,body) VALUES (?,?,?)').run(evidence.id,evidence.scanItemId,summary);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}return evidence;}
  evidenceRelationReviews(evidenceCaseId='') {const rows=evidenceCaseId?this.db.prepare('SELECT body FROM evidence_relation_reviews WHERE evidence_case_id=?').all(evidenceCaseId):this.db.prepare('SELECT body FROM evidence_relation_reviews').all();return rows.map(row=>JSON.parse(row.body));}
  evidenceRelationReview(evidenceCaseId,projectId) {const row=this.db.prepare('SELECT body FROM evidence_relation_reviews WHERE evidence_case_id=? AND project_id=?').get(evidenceCaseId,projectId);return row?JSON.parse(row.body):null;}
  saveEvidenceRelationReview(review) {review.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO evidence_relation_reviews (evidence_case_id,project_id,body) VALUES (?,?,?)').run(review.evidenceCaseId,review.projectId,JSON.stringify(review));return review;}
  scope() {const row=this.db.prepare("SELECT body FROM workspace_scope WHERE id='default'").get();return row?JSON.parse(row.body):{id:'default',targetCompanies:[],updatedAt:null};}
  saveScope(scope) {scope.id='default';scope.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO workspace_scope (id,body) VALUES (?,?)').run('default',JSON.stringify(scope));return scope;}
  monitoringConfig() {const row=this.db.prepare("SELECT body FROM monitoring_config WHERE id='default'").get();return row?JSON.parse(row.body):null;}
  saveMonitoringConfig(config) {config.id='default';config.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO monitoring_config (id,body) VALUES (?,?)').run('default',JSON.stringify(config));return config;}
  scanRuns() {return this.db.prepare('SELECT body FROM scan_runs').all().map(row=>JSON.parse(row.body)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
  scanRun(id) {const row=this.db.prepare('SELECT body FROM scan_runs WHERE id=?').get(id);if(!row)throw new AppError('扫描任务不存在',404);return JSON.parse(row.body);}
  saveScanRun(run) {this.db.prepare('INSERT OR REPLACE INTO scan_runs (id,body) VALUES (?,?)').run(run.id,JSON.stringify(run));return run;}
  scanItems() {return this.db.prepare('SELECT body FROM scan_items').all().map(row=>JSON.parse(row.body)).sort((a,b)=>b.capturedAt.localeCompare(a.capturedAt));}
  scanItemIds() {return this.db.prepare('SELECT id FROM scan_items').all().map(row=>row.id);}
  *iterateScanItems() {for(const row of this.db.prepare('SELECT body FROM scan_items ORDER BY rowid DESC').iterate())yield JSON.parse(row.body);}
  scanItemsMissingEvidenceCases() {
    return this.db.prepare(`SELECT source.body
      FROM scan_item_summaries summary
      JOIN scan_items source ON source.id=summary.id
      LEFT JOIN evidence_cases evidence ON evidence.scan_item_id=summary.id
      WHERE evidence.scan_item_id IS NULL
        AND (json_extract(summary.body,'$.suspicious')=1 OR EXISTS (
          SELECT 1 FROM json_each(summary.body,'$.patentStates') state
          WHERE json_extract(state.value,'$.triage.provider')='dual_agent'
            AND json_extract(state.value,'$.triage.submitterTier')='medium'
            AND COALESCE(json_extract(state.value,'$.triage.decision'),'')<>'approve'
            AND json_extract(state.value,'$.triage.tier') IN ('low','unrelated')
        ))`)
      .all().map(row=>JSON.parse(row.body));
  }
  scanItemIds() {return this.db.prepare('SELECT id FROM scan_items').all().map(row=>row.id);}
  scanItemSummaries() {return this.db.prepare('SELECT body FROM scan_item_summaries').all().map(row=>JSON.parse(row.body)).sort((a,b)=>String(b.capturedAt || '').localeCompare(String(a.capturedAt || '')));}
  scanItemSummary(id) {const row=this.db.prepare('SELECT body FROM scan_item_summaries WHERE id=?').get(id);return row?JSON.parse(row.body):null;}
  scanItem(id) {const row=this.db.prepare('SELECT body FROM scan_items WHERE id=?').get(id);if(!row)throw new AppError('扫描发现不存在',404);return JSON.parse(row.body);}
  scanItemByURL(url) {const row=this.db.prepare('SELECT body FROM scan_items WHERE canonical_url=?').get(url);return row?JSON.parse(row.body):null;}
  scanItemByHash(hash) {const row=this.db.prepare('SELECT body FROM scan_items WHERE content_sha256=? LIMIT 1').get(hash);return row?JSON.parse(row.body):null;}
  saveScanItem(item) {item.updatedAt=now();const body=JSON.stringify(item),summary=JSON.stringify(scanItemSummary(item));this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT OR REPLACE INTO scan_items (id,canonical_url,content_sha256,body) VALUES (?,?,?,?)').run(item.id,item.canonicalUrl,item.sha256,body);this.db.prepare('INSERT OR REPLACE INTO scan_item_summaries (id,body) VALUES (?,?)').run(item.id,summary);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}return item;}
  clearPatentVectors() {this.db.exec('DELETE FROM patent_vectors; DELETE FROM vector_metadata;');}
  replacePatentVectors(projectId,points) {
    const rows=this.db.prepare('SELECT rowid FROM vector_metadata WHERE project_id=?').all(projectId);
    const deleteVector=this.db.prepare('DELETE FROM patent_vectors WHERE rowid=?');for(const row of rows)deleteVector.run(row.rowid);
    this.db.prepare('DELETE FROM vector_metadata WHERE project_id=?').run(projectId);
    const insertMeta=this.db.prepare('INSERT INTO vector_metadata (point_id,project_id,feature_id,body) VALUES (?,?,?,?)');
    const insertVector=this.db.prepare('INSERT INTO patent_vectors (rowid,embedding) VALUES (?,?)');
    for(const point of points){const {vector,...metadata}=point;const result=insertMeta.run(point.id,point.projectId,point.featureId,JSON.stringify(metadata));insertVector.run(BigInt(result.lastInsertRowid),new Uint8Array(vector.buffer));}
    return points.length;
  }
  patentVectorIndexStatus(projectId) {
    const row=this.db.prepare(`SELECT COUNT(*) points,
      MIN(json_extract(body,'$.algorithm')) minimum_algorithm,
      MAX(json_extract(body,'$.algorithm')) maximum_algorithm,
      MIN(json_extract(body,'$.indexedAt')) oldest_indexed_at
      FROM vector_metadata WHERE project_id=?`).get(projectId);
    const consistent=Boolean(row.points && row.minimum_algorithm && row.minimum_algorithm===row.maximum_algorithm);
    return {points:Number(row.points) || 0,algorithm:consistent?row.minimum_algorithm:'',indexedAt:consistent?(row.oldest_indexed_at || null):null};
  }
  searchPatentVectors(vector,limit=24,projectIds=null) {
    if(projectIds?.length){
      const placeholders=projectIds.map(()=>'?').join(',');
      return this.db.prepare(`SELECT m.body, vec_distance_L2(v.embedding, ?) distance FROM vector_metadata m JOIN patent_vectors v ON v.rowid=m.rowid WHERE m.project_id IN (${placeholders}) ORDER BY distance`).all(new Uint8Array(vector.buffer),...projectIds).map(row=>({...JSON.parse(row.body),distance:row.distance}));
    }
    const k=Math.max(1,Math.floor(Number(limit) || 24));
    return this.db.prepare('SELECT m.body, nearest.distance FROM (SELECT rowid,distance FROM patent_vectors WHERE embedding MATCH ? AND k = ? ORDER BY distance) nearest JOIN vector_metadata m ON m.rowid=nearest.rowid')
      .all(new Uint8Array(vector.buffer),k).map(row=>({...JSON.parse(row.body),distance:row.distance}));
  }
  vectorStatus() {const count=this.db.prepare('SELECT COUNT(*) count, COUNT(DISTINCT project_id) patents FROM vector_metadata').get();return {backend:'sqlite-vec',ready:true,version:this.db.prepare('SELECT vec_version() version').get().version,dimensions:384,algorithm:'hash-ngram-v2-engineering',points:Number(count.count),patents:Number(count.patents)};}
  close(){this.db.close();}
}
