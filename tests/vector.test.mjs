import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { createDemo } from '../lib/demo.mjs';
import { newEvidenceDocument, patentTechnicalFeatures } from '../lib/domain.mjs';
import { VECTOR_DIMENSIONS, agentEvidenceContext, ensurePatentIndex, hybridScreenEvidence, indexPatent, localEmbedding, rebuildPatentVectors, vectorScreenEvidence } from '../lib/vector.mjs';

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

test('unchanged patent vectors are reused during startup and rebuilt after a patent update',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-startup-')),store=new Store(directory);
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=createDemo();project.isDemo=false;project.claimsApproved=true;store.saveProject(project);
  const points=indexPatent(store,project),firstStatus=store.patentVectorIndexStatus(project.id);assert.equal(firstStatus.points,points);
  const replace=store.replacePatentVectors.bind(store);let replacements=0;store.replacePatentVectors=(...args)=>{replacements++;return replace(...args);};
  assert.equal(ensurePatentIndex(store,store.project(project.id)),points);assert.equal(replacements,0);
  const changed=store.project(project.id);changed.title+=' 更新';changed.updatedAt=new Date(Date.parse(firstStatus.indexedAt)+1000).toISOString();store.saveProject(changed);
  assert.equal(ensurePatentIndex(store,store.project(project.id)),points);assert.equal(replacements,1);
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

test('generic decomposition labels are removed before vector indexing',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-clean-features-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=createDemo();project.isDemo=false;project.claimsApproved=true;project.claims[0].features.unshift({id:'C1-NOISE',label:'主题名称',text:'一种方法'});
  assert.equal(patentTechnicalFeatures(project).some(feature=>feature.id==='C1-NOISE'),false);assert.equal(indexPatent(store,project),5);
});

test('full-document recall keeps a traceable passage beyond the first 5000 characters',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-deep-passage-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=createDemo();project.isDemo=false;project.claimsApproved=true;store.saveProject(project);indexPatent(store,project);
  const text=`${'产品目录与通用安全说明。'.repeat(700)}\n关键实现：终端接收 RRC 配置，其中包含 CSI-RS 资源参数，并测量 CSI-RS 得到 CQI 后上报。`;
  const document=newEvidenceDocument({title:'X500 完整技术手册',company:'测试厂商',productName:'通信终端',model:'X500',text});
  const [row]=hybridScreenEvidence(store,document,[project]);assert.ok(row.passages.some(passage=>passage.charStart>5000 && passage.excerpt.includes('CSI-RS')));
  const context=agentEvidenceContext(document,[row]);assert.equal(context.strategy,'retrieved_passages');assert.match(context.text,/CSI-RS/);assert.ok(context.sourceLength>5000);
});

test('Chinese data-sending claims recall an English vendor energy-saving article',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-cross-language-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project={...createDemo(),id:'fbab9fe5-9e10-4614-8096-fb06ba63117b',isDemo:false,claimsApproved:true,patentNumber:'CN115866724B',title:'一种数据发送方法、装置及设备',technicalFocus:'5G NR'};
  project.claims=[{id:'C1',number:'1',text:'数据发送方法',features:[
    {id:'F-DATA',label:'根据数据量确定发送策略',text:'基于目标TTI内待发送的数据量确定第二发送策略'},
    {id:'F-RESOURCE',label:'调整时频资源降低能耗',text:'第二发送策略的能耗较低并使用更大的时频资源'},
    {id:'F-POWER',label:'调整发射功率',text:'发送参数包括发射功率'},
    {id:'F-ANTENNA',label:'调整开启天线数目',text:'发送参数包括开启的天线数目和天线端口'}
  ]}];store.saveProject(project);indexPatent(store,project);
  const document=newEvidenceDocument({title:'Energy Saving for 6G Network: Part I',company:'Samsung',productName:'RAN',model:'技术研究',text:'The energy-aware function applies real-time policies for power-aware scheduling and resource control according to traffic demand. It performs time, frequency, spatial and power adaptation, and reduces active transmit antenna ports as traffic load decreases to reduce power consumption.'});
  const [row]=hybridScreenEvidence(store,document,[project]);assert.equal(row.projectId,project.id);assert.ok(row.matchedFeatureIds.includes('F-DATA'));assert.ok(row.matchedFeatureIds.includes('F-RESOURCE'));assert.ok(row.matchedFeatureIds.includes('F-POWER'));assert.ok(row.matchedFeatureIds.includes('F-ANTENNA'));assert.ok(row.relationGroupCoverage>=2);assert.equal(row.matchingVersion,'hybrid-passage-v3');
  const context=agentEvidenceContext(document,[row]);assert.match(context.text,/traffic demand/);assert.match(context.text,/active transmit antenna ports/);
});

test('vector recall does not truncate a portfolio above the former 60-patent boundary',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-61-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const projects=[];
  for(let index=1;index<=61;index++){
    const project=structuredClone(createDemo());project.id=`00000000-0000-4000-8000-${String(index).padStart(12,'0')}`;project.isDemo=false;project.claimsApproved=true;project.patentNumber=`CN61-${String(index).padStart(3,'0')}`;project.title=`无线通信候选专利 ${index}`;store.saveProject(project);indexPatent(store,project);projects.push(project);
  }
  const document=newEvidenceDocument({title:'X900 5G NR 产品手册',company:'测试厂商',productName:'通信终端',model:'X900',text:'终端接收包含 CSI-RS 资源配置的 RRC 配置，测量 CSI-RS 得到 CQI，并按照 CSI 请求在 PUSCH 上发送包含 RI、PMI 和 CQI 的非周期性 CSI 报告。'});
  const rows=vectorScreenEvidence(store,document,projects);assert.equal(rows.length,61);assert.equal(new Set(rows.map(row=>row.projectId)).size,61);assert.equal(rows.some(row=>row.projectId===projects.at(-1).id),true);
});

test('single-patent vector retrieval cannot lose a patent to other patents occupying top-k',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-scoped-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const projects=[];
  for(let index=1;index<=61;index++){const project=structuredClone(createDemo());project.id=`70000000-0000-4000-8000-${String(index).padStart(12,'0')}`;project.isDemo=false;project.claimsApproved=true;store.saveProject(project);indexPatent(store,project);projects.push(project);}
  const document=newEvidenceDocument({title:'X900 5G NR 产品手册',company:'测试厂商',productName:'通信终端',model:'X900',text:'终端接收包含 CSI-RS 资源配置的 RRC 配置，测量 CSI-RS 得到 CQI 并上报。'});
  const rows=vectorScreenEvidence(store,document,[projects.at(-1)]);assert.equal(rows.length,1);assert.equal(rows[0].projectId,projects.at(-1).id);
  const scoped=store.searchPatentVectors(localEmbedding('RRC CSI-RS 资源配置'),1,[projects.at(-1).id]);assert.equal(scoped.length,5);assert.ok(scoped.every(row=>row.projectId===projects.at(-1).id));
});

test('unparsed patent text indexes claims beyond sixty long sections',t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-vector-long-claims-')),store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const project=structuredClone(createDemo());project.isDemo=false;project.claimsApproved=false;project.claims=[];
  project.claimText=Array.from({length:70},(_,index)=>`${index+1}. 无线设备针对独立配置的参数完成数据传输和信道测量，${'网络设备配置不同发送参数和对应时频资源。'.repeat(55)}`).join('\n\n');
  store.saveProject(project);assert.ok(indexPatent(store,project)>60);assert.ok(store.searchPatentVectors(localEmbedding('最后的信道测量和发送参数'),1,[project.id]).length>60);
});
