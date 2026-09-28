import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { digest, id, newEvidenceDocument } from '../lib/domain.mjs';
import { archiveEvidenceDocument, ensureEvidenceLibrary, evidenceLibrarySummary, rebuildEvidenceLibrary } from '../lib/evidence-library.mjs';

test('manual candidate documents keep text, link, metadata and an original upload inside the patent folder',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-evidence-library-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const projectId=id(),project={id:projectId,title:'传感器控制专利',patentNumber:'CN123456789B',jurisdiction:'中国',patentType:'invention',technicalFocus:'传感器',legalStatus:'unverified',claims:[],products:[],mappings:[],createdAt:new Date().toISOString()};
  store.saveProject(project);
  const original=Buffer.from('%PDF-1.4\npublic teardown source\n'),fileId=id();mkdirSync(join(directory,'files'),{recursive:true});writeFileSync(join(directory,'files',`${fileId}.blob`),original);
  store.saveFile({id:fileId,name:'X1 teardown.pdf',type:'application/pdf',sha256:digest(original),size:original.length,createdAt:new Date().toISOString()});
  const text='公开拆解显示 X1 使用压力传感器和控制器。',url='https://expert.example/teardown/x1';
  const document=newEvidenceDocument({title:'X1 拆解报告',documentType:'teardown',company:'Acme',productName:'传感器',model:'X1',version:'2026',market:'中国',url,text,fileId});
  document.screening=[{projectId,patentNumber:project.patentNumber,title:project.title,score:86,matchedFeatures:2,totalFeatures:3,matchedFeatureIds:['C1-F1','C1-F2'],signals:['压力传感器','控制器'],method:'hybrid',status:'candidate'}];store.saveEvidenceDocument(document);

  const [saved]=archiveEvidenceDocument(store,document),summary=evidenceLibrarySummary(store);
  assert.equal(summary.patentCount,1);assert.equal(summary.clueCount,1);assert.match(saved.directory,/^evidence-library\//);
  const clueDirectory=join(directory,saved.clueDirectory);
  assert.equal(readFileSync(join(clueDirectory,'content.txt'),'utf8'),text);
  assert.equal(readFileSync(join(clueDirectory,'source-link.txt'),'utf8'),url+'\n');
  assert.deepEqual(readFileSync(join(clueDirectory,'original-upload.pdf')),original);
  const metadata=JSON.parse(readFileSync(join(clueDirectory,'metadata.json'),'utf8'));
  assert.equal(metadata.patent.projectId,projectId);assert.equal(metadata.originalUpload.name,'X1 teardown.pdf');assert.equal(metadata.legalConclusion,false);
  assert.equal(JSON.parse(readFileSync(join(clueDirectory,'patent-screening.json'),'utf8'))[0].status,'candidate');

  const preserved=readFileSync(join(clueDirectory,'content.txt'),'utf8'),ensured=ensureEvidenceLibrary(store);
  assert.equal(ensured.reused,true);assert.equal(ensured.archived,0);assert.equal(readFileSync(join(clueDirectory,'content.txt'),'utf8'),preserved);

  const rebuilt=rebuildEvidenceLibrary(store);assert.equal(rebuilt.patentCount,1);assert.equal(rebuilt.clueCount,1);assert.equal(rebuilt.archived,1);
});
