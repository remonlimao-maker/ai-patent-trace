import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, now } from './domain.mjs';
import * as sqliteVec from 'sqlite-vec';

export class Store {
  constructor(directory) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.directory=directory;
    this.db = new DatabaseSync(join(directory,'patent-trace.sqlite'),{allowExtension:true});
    sqliteVec.load(this.db);this.db.enableLoadExtension(false);
    chmodSync(join(directory,'patent-trace.sqlite'),0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence_documents (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence_cases (id TEXT PRIMARY KEY, scan_item_id TEXT UNIQUE NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS workspace_scope (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS monitoring_config (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS scan_runs (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS scan_items (id TEXT PRIMARY KEY, canonical_url TEXT UNIQUE NOT NULL, content_sha256 TEXT NOT NULL, body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS scan_items_sha256 ON scan_items(content_sha256); CREATE TABLE IF NOT EXISTS vector_metadata (rowid INTEGER PRIMARY KEY, point_id TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL, feature_id TEXT NOT NULL, body TEXT NOT NULL); CREATE INDEX IF NOT EXISTS vector_metadata_project ON vector_metadata(project_id); CREATE VIRTUAL TABLE IF NOT EXISTS patent_vectors USING vec0(embedding float[384]);`);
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
  evidenceCase(id) {const row=this.db.prepare('SELECT body FROM evidence_cases WHERE id=?').get(id);if(!row)throw new AppError('可疑证据包不存在',404);return JSON.parse(row.body);}
  evidenceCaseByScanItem(scanItemId) {const row=this.db.prepare('SELECT body FROM evidence_cases WHERE scan_item_id=?').get(scanItemId);return row?JSON.parse(row.body):null;}
  saveEvidenceCase(evidence) {evidence.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO evidence_cases (id,scan_item_id,body) VALUES (?,?,?)').run(evidence.id,evidence.scanItemId,JSON.stringify(evidence));return evidence;}
  scope() {const row=this.db.prepare("SELECT body FROM workspace_scope WHERE id='default'").get();return row?JSON.parse(row.body):{id:'default',targetCompanies:[],updatedAt:null};}
  saveScope(scope) {scope.id='default';scope.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO workspace_scope (id,body) VALUES (?,?)').run('default',JSON.stringify(scope));return scope;}
  monitoringConfig() {const row=this.db.prepare("SELECT body FROM monitoring_config WHERE id='default'").get();return row?JSON.parse(row.body):null;}
  saveMonitoringConfig(config) {config.id='default';config.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO monitoring_config (id,body) VALUES (?,?)').run('default',JSON.stringify(config));return config;}
  scanRuns() {return this.db.prepare('SELECT body FROM scan_runs').all().map(row=>JSON.parse(row.body)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
  scanRun(id) {const row=this.db.prepare('SELECT body FROM scan_runs WHERE id=?').get(id);if(!row)throw new AppError('扫描任务不存在',404);return JSON.parse(row.body);}
  saveScanRun(run) {this.db.prepare('INSERT OR REPLACE INTO scan_runs (id,body) VALUES (?,?)').run(run.id,JSON.stringify(run));return run;}
  scanItems() {return this.db.prepare('SELECT body FROM scan_items').all().map(row=>JSON.parse(row.body)).sort((a,b)=>b.capturedAt.localeCompare(a.capturedAt));}
  scanItem(id) {const row=this.db.prepare('SELECT body FROM scan_items WHERE id=?').get(id);if(!row)throw new AppError('扫描发现不存在',404);return JSON.parse(row.body);}
  scanItemByURL(url) {const row=this.db.prepare('SELECT body FROM scan_items WHERE canonical_url=?').get(url);return row?JSON.parse(row.body):null;}
  scanItemByHash(hash) {const row=this.db.prepare('SELECT body FROM scan_items WHERE content_sha256=? LIMIT 1').get(hash);return row?JSON.parse(row.body):null;}
  saveScanItem(item) {item.updatedAt=now();this.db.prepare('INSERT OR REPLACE INTO scan_items (id,canonical_url,content_sha256,body) VALUES (?,?,?,?)').run(item.id,item.canonicalUrl,item.sha256,JSON.stringify(item));return item;}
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
  searchPatentVectors(vector,limit=24) {
    const k=Math.max(1,Math.min(100,Number(limit) || 24));
    return this.db.prepare('SELECT m.body, nearest.distance FROM (SELECT rowid,distance FROM patent_vectors WHERE embedding MATCH ? AND k = ? ORDER BY distance) nearest JOIN vector_metadata m ON m.rowid=nearest.rowid')
      .all(new Uint8Array(vector.buffer),k).map(row=>({...JSON.parse(row.body),distance:row.distance}));
  }
  vectorStatus() {const count=this.db.prepare('SELECT COUNT(*) count, COUNT(DISTINCT project_id) patents FROM vector_metadata').get();return {backend:'sqlite-vec',ready:true,version:this.db.prepare('SELECT vec_version() version').get().version,dimensions:384,algorithm:'hash-ngram-v1',points:Number(count.count),patents:Number(count.patents)};}
  close(){this.db.close();}
}
