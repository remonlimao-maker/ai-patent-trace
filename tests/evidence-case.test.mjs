import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { digest, id, now } from '../lib/domain.mjs';
import { evidenceCaseSummary, recordEvidenceRelationReview, recordHumanReview, syncEvidenceCase } from '../lib/evidence-case.mjs';
import { evidenceLibrarySummary } from '../lib/evidence-library.mjs';

function suspiciousItem(){
  const text='Acme X100 manual discloses a controller that measures CSI-RS and reports CQI.';
  return {id:id(),title:'Acme X100 Product Manual',url:'https://docs.acme.example/x100',canonicalUrl:'https://docs.acme.example/x100',domain:'docs.acme.example',text,sha256:digest(text),kind:'web_extract',sourceType:'manual',lane:'targeted',query:'Acme X100 CSI-RS manual',targetCompanyId:id(),company:'Acme',inScope:true,publishedDate:'2026-09-01',capturedAt:now(),firstSeenAt:now(),lastSeenAt:now(),suspicious:true,
    screening:[{projectId:id(),patentNumber:'CN-TEST-1',title:'无线测量专利',score:88,matchedFeatures:2,totalFeatures:3,matchedFeatureIds:['C1-F1','C1-F2'],signals:['CSI-RS','CQI'],method:'hybrid',status:'candidate'}],
    triage:{tier:'high',reason:'具体型号手册披露候选技术流程。',productName:'终端',model:'X100',version:'2026',patentProjectIds:[],quotes:['measures CSI-RS and reports CQI'],gaps:['核对销售版本'],provider:'deepseek',modelName:'deepseek-test',assessedAt:now()}};
}

test('suspicious findings create versioned evidence packages without overwriting snapshots',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-evidence-case-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const item=suspiciousItem();store.saveScanItem(item);
  let evidence=syncEvidenceCase(store,item,'run-1');
  assert.equal(evidence.snapshots.length,1);assert.equal(evidence.snapshots[0].text,item.text);assert.equal(evidence.humanReview.status,'pending');assert.equal(evidence.assessments[0].provider,'deepseek');
  const originalHash=evidence.snapshots[0].sha256;
  let library=evidenceLibrarySummary(store);assert.equal(library.patentCount,1);assert.equal(library.clueCount,1);
  const patentDirectory=join(directory,'evidence-library',library.patents[0].directory),firstIndex=JSON.parse(readFileSync(join(patentDirectory,'index.json'),'utf8'));
  assert.equal(readFileSync(join(patentDirectory,'clues',firstIndex.clues[0].directory,'content.txt'),'utf8'),item.text);
  assert.equal(readFileSync(join(patentDirectory,'clues',firstIndex.clues[0].directory,'source-link.txt'),'utf8'),item.url+'\n');

  item.text+=' Updated public revision.';item.sha256=digest(item.text);item.lastSeenAt=now();item.triage={...item.triage,tier:'medium',reason:'更新版本仍保留候选特征，但需要更多产品证据。',provider:'openai',modelName:'gpt-test',assessedAt:now()};store.saveScanItem(item);
  evidence=syncEvidenceCase(store,item,'run-2');
  assert.equal(evidence.snapshots.length,2);assert.equal(evidence.snapshots[0].sha256,originalHash);assert.equal(evidence.snapshots[1].text,item.text);assert.equal(evidence.assessments.length,2);assert.deepEqual(evidence.sourceRunIds,['run-1','run-2']);
  library=evidenceLibrarySummary(store);assert.equal(library.clueCount,2);
  const secondIndex=JSON.parse(readFileSync(join(patentDirectory,'index.json'),'utf8'));assert.equal(secondIndex.clues.length,2);assert.deepEqual(new Set(secondIndex.clues.map(clue=>clue.sha256)),new Set([originalHash,item.sha256]));
  const summary=evidenceCaseSummary(evidence);assert.equal(summary.summaryVersion,1);assert.equal(summary.snapshotCount,2);assert.equal(summary.currentTriage.provider,'openai');assert.ok(!('text' in summary));
  const [storedSummary]=store.evidenceCaseSummaries();assert.equal(storedSummary.id,evidence.id);assert.equal(storedSummary.snapshotCount,2);assert.ok(!('snapshots' in storedSummary));
});

test('startup evidence repair loads approved and disputed scans without a case',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-evidence-repair-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const pending=suspiciousItem();pending.id='pending-case';pending.canonicalUrl='https://example.com/pending';pending.url=pending.canonicalUrl;pending.sha256='pending-hash';
  const existing=suspiciousItem();existing.id='existing-case';existing.canonicalUrl='https://example.com/existing';existing.url=existing.canonicalUrl;existing.sha256='existing-hash';
  const unrelated=suspiciousItem();unrelated.id='not-suspicious';unrelated.canonicalUrl='https://example.com/unrelated';unrelated.url=unrelated.canonicalUrl;unrelated.sha256='unrelated-hash';unrelated.suspicious=false;
  const disputed=suspiciousItem();disputed.id='disputed-case';disputed.canonicalUrl='https://example.com/disputed';disputed.url=disputed.canonicalUrl;disputed.sha256='disputed-hash';disputed.suspicious=false;disputed.patentStates={[disputed.screening[0].projectId]:{triage:{tier:'low',provider:'dual_agent',submitterTier:'medium',decision:'downgrade'}}};
  store.saveScanItem(pending);store.saveScanItem(existing);store.saveScanItem(unrelated);store.saveScanItem(disputed);syncEvidenceCase(store,existing);
  assert.deepEqual(new Set(store.scanItemsMissingEvidenceCases().map(item=>item.id)),new Set(['pending-case','disputed-case']));
  assert.ok(syncEvidenceCase(store,disputed));
});

test('human conclusions require named reviewers and preserve review history',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-human-review-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  let evidence=syncEvidenceCase(store,suspiciousItem());
  assert.throws(()=>recordHumanReview(evidence,{status:'closed',conclusion:'infringement_opinion',reviewerRole:'lawyer',reviewer:'',note:'结论'}),/复查人员/);
  evidence=recordHumanReview(evidence,{status:'in_review',conclusion:'continue_investigation',reviewerRole:'patent_engineer',reviewer:'李工',note:'型号已确认，仍需补充销售期间证据。'});store.saveEvidenceCase(evidence);
  evidence=recordHumanReview(store.evidenceCase(evidence.id),{status:'escalated',conclusion:'potential_infringement',reviewerRole:'patent_attorney',reviewer:'王代理师',note:'逐项比对已接近完整覆盖，提交律师复核。'});store.saveEvidenceCase(evidence);
  assert.equal(evidence.reviewHistory.length,1);assert.equal(evidence.reviewHistory[0].reviewer,'李工');assert.equal(evidence.humanReview.reviewer,'王代理师');assert.equal(evidence.humanReview.humanAuthored,true);
  assert.throws(()=>recordHumanReview(evidence,{status:'automatic',conclusion:'undetermined',reviewerRole:'other',reviewer:'系统',note:'自动结论'}),/状态无效/);
});

test('human review is isolated by patent and evidence relation',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-relation-review-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const item=suspiciousItem(),firstProjectId=item.screening[0].projectId,secondProjectId=id();
  item.screening.push({...item.screening[0],projectId:secondProjectId,patentNumber:'CN-TEST-2',title:'另一件无线专利',score:72});
  store.saveScanItem(item);const evidence=syncEvidenceCase(store,item);
  const saved=store.saveEvidenceRelationReview(recordEvidenceRelationReview(null,evidence.id,firstProjectId,{status:'closed',conclusion:'continue_investigation',reviewerRole:'patent_engineer',reviewer:'李工',note:'只完成第一件专利与该资料的比对。'}));
  assert.equal(saved.humanReview.status,'closed');
  assert.equal(store.evidenceRelationReview(evidence.id,secondProjectId),null);
  const revised=store.saveEvidenceRelationReview(recordEvidenceRelationReview(saved,evidence.id,firstProjectId,{status:'escalated',conclusion:'potential_infringement',reviewerRole:'patent_attorney',reviewer:'王代理师',note:'第一件专利关系升级复核。'}));
  assert.equal(revised.reviewHistory.length,1);assert.equal(revised.reviewHistory[0].reviewer,'李工');
  assert.equal(store.evidenceRelationReview(evidence.id,secondProjectId),null);
});
