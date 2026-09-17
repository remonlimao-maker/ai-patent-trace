import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { createDemo } from '../lib/demo.mjs';
import { newEvidenceDocument } from '../lib/domain.mjs';
import { VECTOR_DIMENSIONS, hybridScreenEvidence, indexPatent, localEmbedding, rebuildPatentVectors } from '../lib/vector.mjs';

test('local patent embeddings are deterministic, normalized and searchable',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-test-')), store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const a=localEmbedding('终端接收 RRC 配置并测量 CSI-RS'),b=localEmbedding('终端接收 RRC 配置并测量 CSI-RS');
  assert.equal(a.length,VECTOR_DIMENSIONS);assert.deepEqual([...a],[...b]);
  const norm=Math.sqrt([...a].reduce((sum,value)=>sum+value*value,0));assert.ok(Math.abs(norm-1)<0.00001);
  const project=createDemo();project.id='6d13415f-6387-4b54-b596-e502143ac950';project.isDemo=false;project.claimsApproved=true;store.saveProject(project);
  assert.equal(indexPatent(store,project),5);assert.deepEqual(store.vectorStatus().points,5);
  const nearest=store.searchPatentVectors(localEmbedding('RRC CSI-RS 资源配置'),3);assert.equal(nearest.length,3);assert.ok(nearest[0].distance<=nearest[1].distance);
});

test('vector screening is merged with traceable keyword recall and can be rebuilt',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-rebuild-')), store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=createDemo();project.isDemo=false;project.claimsApproved=true;store.saveProject(project);indexPatent(store,project);
  const document=newEvidenceDocument({title:'X100 射频手册',company:'测试厂商',productName:'通信终端',model:'X100',
    text:'终端接收 RRC 配置，其中包含 CSI-RS 资源参数，并对 CSI-RS 进行测量得到 CQI。'});
  const rows=hybridScreenEvidence(store,document,[project]);assert.equal(rows[0].projectId,project.id);assert.equal(rows[0].method,'hybrid');assert.ok(rows[0].vectorScore>0);
  const status=rebuildPatentVectors(store,[project]);assert.equal(status.patents,1);assert.equal(status.points,5);
});

test('claim text provides patent-level similarity recall before feature decomposition',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-claim-text-')), store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=createDemo();project.id='7b0fc04e-b67b-4f9d-b8bb-2cbaf56a4012';project.isDemo=false;project.claims=[];project.claimsApproved=false;
  project.claimText='1. 一种无线通信方法，包括：网络设备发送用于上行载波聚合的功率控制参数；终端依据所述功率控制参数确定多个载波的发射功率。\n\n2. 根据权利要求1所述的方法，其中所述网络设备为5G NR基站。';
  store.saveProject(project);assert.ok(indexPatent(store,project)>0);
  const document=newEvidenceDocument({title:'X200 5G NR 技术资料',company:'测试厂商',productName:'无线终端',model:'X200',text:'该终端支持上行载波聚合，并根据基站配置的功率控制参数确定多个载波的发射功率。'});
  const rows=hybridScreenEvidence(store,document,[project]);assert.equal(rows[0].projectId,project.id);assert.equal(rows[0].analysisLevel,'claim_text');assert.ok(rows[0].signals[0].includes('专利原文片段'));
});
