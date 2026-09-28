import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from '../lib/demo.mjs';
import { claimSetCandidates, splitPatentClaims, inferClaimDependency, validateClaims, validateMappings, claimVariants, productSummary, source, newEvidenceDocument, screenEvidence, archiveMappings, targetCompany, matchTargetCompany, companyIdentityConflict, companyWebsiteHost, newProject, reconcileClaimText } from '../lib/domain.mjs';
import { markdownReport, csvReport } from '../lib/report.mjs';

test('demo has traceable evidence and missing evidence never becomes complete',()=>{
  const p=createDemo();assert.equal(p.claims.length,1);assert.equal(p.mappings.length,15);
  assert.ok(p.mappings.every(m=>m.status==='unknown' || m.evidence.length));
  const summary=productSummary(p,p.products[0]);assert.equal(summary.coverage,80);assert.equal(summary.priority,'evidence');
  assert.equal(p.claims[0].coverageWarning,'');
});

test('invented quotations and evidence from another product are rejected',()=>{
  const p=createDemo(), product=p.products[0], other=p.products[1];
  const rows=validateMappings([
    {featureId:'C1-F1',status:'direct',evidence:[{sourceId:other.sources[0].id,quote:'终端接收基站 RRC 消息，其中包含 CSI-RS 资源配置。'}]},
    {featureId:'C1-F2',status:'direct',evidence:[{sourceId:product.sources[0].id,quote:'这句话从来没有出现在原文里面。'}]}
  ],p.claims,product);
  assert.equal(rows.length,5);assert.ok(rows.every(r=>r.status==='unknown'));assert.ok(rows[0].validationNotes.length);
});

test('search excerpts cannot establish direct or contradictory evidence',()=>{
  const p=createDemo(), x=p.products[0];x.sources[0].kind='search_excerpt';
  const rows=validateMappings(p.mappings.filter(m=>m.productId===x.id),p.claims,x);
  assert.equal(rows[0].status,'indirect');assert.equal(rows[4].status,'unknown');
});

test('wireless standard references cannot establish product implementation',()=>{
  const p=createDemo(), x=p.products[0];x.sources[0].kind='standard_reference';
  const rows=validateMappings(p.mappings.filter(m=>m.productId===x.id),p.claims,x);
  assert.ok(rows.every(r=>r.status==='unknown'));
  assert.match(rows[0].validationNotes.join(''),/标准规范/);
  assert.equal(source({title:'3GPP TS 38.214',text:'reference text'}).kind,'standard_reference');
});

test('whitespace-only citation differences are accepted; short and empty quotes fail',()=>{
  const p=createDemo(), x=p.products[0];
  let r=validateMappings([{featureId:'C1-F1',status:'direct',evidence:[{sourceId:x.sources[0].id,quote:'Astra X1 接收基站发送的 RRC 配置，\n配置中包含 CSI-RS 资源参数。'}]}],p.claims,x);
  assert.equal(r[0].status,'direct');
  r=validateMappings([{featureId:'C1-F1',status:'direct',evidence:[{sourceId:x.sources[0].id,quote:'。'}]}],p.claims,x);
  assert.equal(r[0].status,'unknown');
});

test('duplicate feature mappings are rejected',()=>{
  const p=createDemo();assert.throws(()=>validateMappings([{featureId:'C1-F1'},{featureId:'C1-F1'}],p.claims,p.products[0]),/重复/);
});

test('claims and features must be verbatim and omitted claims are detected',()=>{
  assert.throws(()=>validateClaims([{number:'1',text:'并不存在的权利要求',features:[{label:'测试',text:'并不存在'}]}],'原文'),/不在导入文本/);
  assert.throws(()=>validateClaims([{number:'1',text:'1. 原文。',features:[{label:'测试',text:'幻觉'}]}],'1. 原文。'),/无法回溯/);
  assert.throws(()=>validateClaims([{number:'1',text:'1. 原文。',features:[{label:'测试',text:'1. 原文。'}]}],'1. 原文。\n2. 从属。'),/未被拆解/);
});

test('claim source is split locally and partial validated results can be saved safely',()=>{
  const text='权利要求书\n1. 一种装置，包括甲模块。\n2）根据权利要求1所述的装置，还包括乙模块。';
  const parts=splitPatentClaims(text);assert.equal(parts.length,2);assert.equal(parts[0].number,'1');assert.equal(parts[1].number,'2');assert.match(parts[1].text,/^2）/);
  const partial=validateClaims([{number:'1',text:parts[0].text,parentNumbers:[],dependencyMode:'all',features:[{label:'装置',text:parts[0].text}]}],text,{requireAll:false});
  assert.equal(partial.length,1);assert.throws(()=>validateClaims(partial,text),/权利要求 2 未被拆解/);
});

test('claim splitting ignores component reference numbers and rejects repeated multilingual sections',()=>{
  const text='1. 一种装置，包括：\n103、第一处理单元；\n101、第一天线。\n2. 根据权利要求1所述的装置，还包括控制器。';
  const parts=splitPatentClaims(text);assert.equal(parts.length,2);assert.match(parts[0].text,/103、第一处理单元/);assert.equal(parts[1].number,'2');
  const claims=validateClaims(parts.map(part=>({number:part.number,text:part.text,parentNumbers:part.number==='2'?['1']:[],features:[{label:`权利要求${part.number}`,text:part.text}]})),text);
  assert.equal(claims.length,2);
  const multilingual='1. 一种通信方法。\n2. 根据权利要求1所述的方法。\n1. A communication method.\n2. The method of claim 1.';
  const sets=claimSetCandidates(multilingual);assert.equal(sets.length,2);assert.equal(sets[0].language,'中文内容');assert.equal(sets[0].count,2);assert.equal(sets[1].language,'英文内容');assert.equal(sets[1].count,2);assert.notEqual(sets[0].id,sets[1].id);
  const noisy=claimSetCandidates('1. 17 18\nEP 3 627 913 B1\nof the accompanying drawings in FIG. 3.\n2. More description.\n1. Verfahren, wobei das Verfahren umfasst einen Schritt.');assert.equal(noisy[0].kind,'possible_noise');assert.equal(noisy[1].language,'德文内容');
  assert.throws(()=>splitPatentClaims(multilingual),/发现 2 套可能的权利要求/);
});

test('incomplete decomposition blocks full-coverage priority',()=>{
  const text='1. 包括传感器和控制器。';
  const claims=validateClaims([{number:'1',text,features:[{label:'传感器',text:'传感器'}]}],text);
  assert.ok(claims[0].coverageWarning);
  const p=createDemo();p.claims=claims;p.mappings=p.mappings.slice(0,1);p.mappings[0].status='direct';
  assert.equal(productSummary(p,p.products[0]).priority,'evidence');
});

test('dependent claim variants inherit limitations and preserve alternatives',()=>{
  const definitions=[{number:'1',text:'1. 包括甲。',parentNumbers:[],features:[{label:'甲',text:'1. 包括甲。'}]},
    {number:'2',text:'2. 包括乙。',parentNumbers:[],features:[{label:'乙',text:'2. 包括乙。'}]},
    {number:'3',text:'3. 根据权利要求1或2所述，还包括丙。',parentNumbers:['1','2'],dependencyMode:'any',features:[{label:'丙',text:'3. 根据权利要求1或2所述，还包括丙。'}]}];
  const claims=validateClaims(definitions,definitions.map(x=>x.text).join('\n'));
  const variants=claimVariants(claims,'3');assert.equal(variants.length,2);
  assert.deepEqual(variants.map(v=>v.features.map(f=>f.id)),[['C1-F1','C3-F1'],['C2-F1','C3-F1']]);
  assert.throws(()=>validateClaims([{...definitions[2],parentNumbers:[]}],definitions[2].text,{requireAll:false}),/引用/);
});

test('claim dependency is inferred locally across common claim reference forms',()=>{
  assert.deepEqual(inferClaimDependency('1. 一种通信方法，包括发送数据。','1').parentNumbers,[]);
  const chinese=inferClaimDependency('4. 根据权利要求1-3中任一项所述的方法，还包括测量信道。','4');
  assert.equal(chinese.claimType,'dependent');assert.deepEqual(chinese.parentNumbers,['1','2','3']);assert.equal(chinese.dependencyMode,'any');
  const combined=inferClaimDependency('3. 根据权利要求1和2所述的系统，还包括控制器。','3');
  assert.deepEqual(combined.parentNumbers,['1','2']);assert.equal(combined.dependencyMode,'all');
  const english=inferClaimDependency('4. The method according to any one of claims 1 to 3, further comprising scheduling.','4');
  assert.deepEqual(english.parentNumbers,['1','2','3']);assert.equal(english.dependencyMode,'any');
  const text='1. 一种装置，包括甲。\n2. 根据权利要求1所述的装置，还包括乙。',parts=splitPatentClaims(text);
  const claims=validateClaims(parts.map(part=>({number:part.number,text:part.text,features:[{label:`特征${part.number}`,text:part.text}]})),text);
  assert.equal(claims[0].claimType,'independent');assert.equal(claims[1].claimType,'dependent');assert.deepEqual(claims[1].parentNumbers,['1']);assert.equal(claims[1].dependencySource,'local_rule');
});

test('out-of-order and absent dependencies are rejected',()=>{
  assert.throws(()=>validateClaims([{number:'1',text:'1. 装置。',parentNumbers:['2'],features:[{label:'装置',text:'1. 装置。'}]}],'1. 装置。'),/引用/);
});

test('previous mappings and human reviews are archived before invalidation',()=>{
  const p=createDemo();p.mappings[0].review={status:'direct',note:'checked'};
  archiveMappings(p,'new evidence',p.products[0].id);
  assert.equal(p.mappings.length,10);assert.equal(p.mappingHistory[0].mappings.length,5);assert.equal(p.mappingHistory[0].mappings[0].review.note,'checked');
});

test('source snapshots have stable content hashes and safe URLs',()=>{
  const a=source({title:'A',text:'测试证据文本'}),b=source({title:'B',text:'测试证据文本'});
  assert.equal(a.sha256,b.sha256);assert.notEqual(a.id,b.id);
  assert.throws(()=>source({title:'x',text:'text',url:'javascript:alert(1)'}),/有效/);
});

test('editing one claim preserves every unchanged decomposition and mapping',()=>{
  const original='1. 一种装置，包括甲模块。\n2. 根据权利要求1所述的装置，还包括乙模块。\n3. 根据权利要求2所述的装置，还包括丙模块。',updated='1. 一种装置，包括甲模块。\n2. 根据权利要求1所述的装置，还包括修改后的乙模块。\n3. 根据权利要求2所述的装置，还包括丙模块。',project=newProject({title:'增量编辑',claimText:original});
  project.claims=validateClaims(splitPatentClaims(original).map(claim=>({number:claim.number,text:claim.text,features:[{label:`特征${claim.number}`,text:claim.text}]})),original);project.claimsApproved=true;project.claimsApprovedAt='2026-09-20T00:00:00.000Z';project.claimsApprovedBy='team';project.mappings=project.claims.map(claim=>({id:`M${claim.number}`,claimId:claim.id,featureId:claim.features[0].id,productId:'P1',status:'unknown',evidence:[]}));
  const summary=reconcileClaimText(project,updated);
  assert.deepEqual(summary.changedNumbers,['2']);assert.deepEqual(summary.pendingNumbers,['2']);assert.deepEqual(summary.preservedNumbers,['1','3']);assert.equal(summary.archivedMappings,1);assert.deepEqual(project.claims.map(claim=>claim.number),['1','3']);assert.deepEqual(project.mappings.map(mapping=>mapping.id),['M1','M3']);assert.deepEqual(project.mappingHistory.at(-1).mappings.map(mapping=>mapping.id),['M2']);assert.equal(project.claimsApproved,false);assert.equal(project.claimTextHistory.length,1);
});

test('target companies normalize lists and match formal names or aliases',()=>{
  const company=targetCompany({name:'测试科技有限公司',aliases:'Test Tech、测试科技；Test-Tech',categories:'传统RAN、Open RAN、传统RAN',markets:'中国, 欧洲',productLines:'5G 模组\n基带芯片',website:'https://example.com'});
  assert.deepEqual(company.aliases,['Test Tech','测试科技']);assert.deepEqual(company.categories,['传统RAN','Open RAN']);assert.equal(company.markets.length,2);assert.equal(company.status,'active');
  assert.equal(matchTargetCompany('Test-Tech',[company]).id,company.id);assert.equal(matchTargetCompany('测试科技',[company]).id,company.id);
  assert.equal(companyWebsiteHost('https://www.example.com/products'),'example.com');
  assert.equal(companyIdentityConflict([company],targetCompany({name:'Another',website:'https://docs.example.com'})).field,'website');
  assert.equal(companyIdentityConflict([company],targetCompany({name:'Other',website:'https://other.example'})),null);
  assert.equal(matchTargetCompany('其他公司',[company]),null);assert.throws(()=>targetCompany({name:'测试',website:'javascript:alert(1)'}),/有效/);assert.throws(()=>targetCompany({name:'测试',status:'deleted'}),/状态/);
});

test('external product documents screen across real patents and preserve manual attachments',()=>{
  const real=createDemo();real.id='real-patent';real.isDemo=false;real.claimsApproved=true;real.patentNumber='CN-TEST-1';
  const demo=createDemo();
  const document=newEvidenceDocument({title:'X100 技术手册',documentType:'manual',company:'测试厂商',productName:'通信模组',model:'X100',market:'中国',
    text:'X100 接收基站下发的 RRC 配置，其中包含 CSI-RS 资源参数，并对 CSI-RS 进行测量以计算 CQI。'});
  let rows=screenEvidence(document,[demo,real]);
  assert.equal(rows.length,1);assert.equal(rows[0].projectId,real.id);assert.ok(rows[0].matchedFeatures>=2);assert.ok(rows[0].score>0);
  document.text='正文没有任何相同技术术语';document.attachments=[{projectId:real.id,productId:'product-1'}];rows=screenEvidence(document,[real]);
  assert.equal(rows.length,1);assert.equal(rows[0].status,'attached');assert.equal(rows[0].score,0);
});

test('exports preserve demo labels, evidence, and formula safety',()=>{
  const p=createDemo();p.products[0].company='  =HYPERLINK("https://example.com")';
  const md=markdownReport(p),csv=csvReport(p);
  assert.match(md,/虚构演示报告/);assert.match(md,/SHA-256/);assert.match(md,/待补证/);
  assert.ok(csv.startsWith('\ufeff'));p.title='=malicious';assert.ok(csvReport(p).includes('"\'=malicious"'));
  p.title=' \t=malicious';assert.ok(csvReport(p).includes('"\' \t=malicious"'));
});
