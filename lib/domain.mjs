import { createHash, randomUUID } from 'node:crypto';
import { engineeringConceptTerms } from './technical-terms.mjs';

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const digest = text => createHash('sha256').update(text).digest('hex');
export const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/gu, '');
export const STATUSES = ['direct', 'indirect', 'unknown', 'contradictory'];
export const STATUS_LABELS = {direct:'直接支持', indirect:'间接支持', unknown:'待补证', contradictory:'存在相反证据'};
export const EVIDENCE_TYPES = ['manual','teardown','whitepaper','test_report','certification','firmware','other'];
export const EVIDENCE_TYPE_LABELS = {manual:'产品说明书',teardown:'拆解报告',whitepaper:'技术白皮书',test_report:'测试报告',certification:'认证资料',firmware:'固件 / SDK 资料',other:'其他公开资料'};
export const COMPANY_PRIORITIES = ['high','normal','watch'];

const CLAIM_START=/^[ \t]*(\d{1,3})[.、．)）](?!\d)/gm;

export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function required(value, label, max = 60000) {
  if (typeof value !== 'string' || !value.trim()) throw new AppError(`${label}不能为空`);
  if (value.length > max) throw new AppError(`${label}超过 ${max} 字符上限，请缩小分析范围`);
  return value.trim();
}

// Split the user's source text locally so a model never needs to reproduce an
// entire patent just to identify claim boundaries. The exact source slice is
// retained and later becomes the only accepted claim text.
export function claimSetCandidates(value) {
  const text=required(value,'权利要求原文');
  const markers=[...text.matchAll(CLAIM_START)].map(marker=>({marker,number:Number(marker[1])})).filter(item=>item.number<=100);
  if(!markers.length)return [{id:digest(text).slice(0,16),label:'完整内容',language:'未识别语言',count:1,preview:text.slice(0,360),text,claims:[{number:'1',text}]}];
  const starts=markers.filter(item=>item.number===1);
  if(!starts.length)return [];
  return starts.map((first,index)=>{
    const end=starts[index+1]?.marker.index ?? text.length;
    const region=markers.filter(item=>item.marker.index>=first.marker.index && item.marker.index<end);
    const selected=[first];let expected=2;
    for(const item of region.slice(1))if(item.number===expected){selected.push(item);expected++;}
    const claims=selected.map((item,claimIndex)=>({number:String(item.number),text:text.slice(item.marker.index,selected[claimIndex+1]?.marker.index ?? end).trim()}));
    const candidateText=text.slice(first.marker.index,end).trim(),sample=candidateText.slice(0,1200),han=(sample.match(/[\p{Script=Han}]/gu) || []).length,latin=(sample.match(/[A-Za-z]/g) || []).length;
    const scores={英文:(sample.match(/\b(?:method|apparatus|device|system|wherein|compris(?:es|ing)|configured|claim)\b/gi) || []).length,
      德文:(sample.match(/\b(?:Verfahren|Vorrichtung|System|wobei|umfasst|Anspruch|gekennzeichnet)\b/giu) || []).length,
      法文:(sample.match(/\b(?:procédé|dispositif|système|comprend|revendication|caractérisé)\b/giu) || []).length};
    const detected=Object.entries(scores).sort((a,b)=>b[1]-a[1])[0],language=han>=6 && han>=latin*.25?'中文内容':detected?.[1]?`${detected[0]}内容`:latin>=12?'外文内容':'待确认内容';
    const possibleNoise=/^[ \t]*1[.、．)）][ \t]+\d+(?:[ \t]+\d+)+[ \t]*(?:\n[ \t]*)?EP\b/iu.test(sample) || /accompanying drawings|\[\s*0?\d{3,4}\s*\]/iu.test(sample.slice(0,260));
    return {id:digest(`${index}:${candidateText}`).slice(0,16),label:`第 ${index+1} 套`,language,count:claims.length,preview:claims[0].text.slice(0,360),kind:possibleNoise?'possible_noise':'claim_set',note:possibleNoise?'开头更像说明书或页码，不建议选择': '',text:candidateText,claims};
  });
}

export function splitPatentClaims(value) {
  const text=required(value,'权利要求原文');
  const candidates=claimSetCandidates(text);
  if(!candidates.length)throw new AppError('没有找到从“1”开始的权利要求，请检查导入内容');
  if(candidates.length>1)throw new AppError(`发现 ${candidates.length} 套可能的权利要求，请先选择需要拆解的一套`);
  if(candidates[0].claims.length>100)throw new AppError('权利要求超过 100 项，请拆分为多个调查项目');
  return candidates[0].claims;
}

// Claim dependency is a textual/legal relationship, so identify it locally
// before asking a model to decompose technical features. This avoids spending
// tokens on a deterministic task and prevents a model from inventing parents.
export function inferClaimDependency(value, claimNumber='') {
  const text=String(value || ''),current=Number(claimNumber) || Infinity,references=new Set(),matches=[];
  const pattern=/(?:权利要求(?:第)?|claims?|anspr(?:uch|üche|ueche)|revendications?)\s*([0-9]{1,3}(?:\s*(?:[-—–~～、,，和或及]|至|到|to|through|and|or|bis|und|oder|à|au|et|ou)\s*[0-9]{1,3})*)/giu;
  for(const match of text.matchAll(pattern)){
    const expression=match[1],local=new Set([...expression.matchAll(/\d{1,3}/g)].map(item=>Number(item[0])));
    for(const range of expression.matchAll(/(\d{1,3})\s*(?:[-—–~～]|至|到|to|through|bis|à|au)\s*(\d{1,3})/giu)){
      const start=Number(range[1]),end=Number(range[2]);
      if(end>=start && end-start<=30)for(let number=start;number<=end;number++)local.add(number);
    }
    for(const number of local)if(number>0 && number<current)references.add(String(number));
    matches.push({index:match.index || 0,length:match[0].length,expression});
  }
  const parentNumbers=[...references].sort((left,right)=>Number(left)-Number(right));
  if(!parentNumbers.length)return {claimType:'independent',parentNumbers:[],dependencyMode:'all',source:'local_rule',confidence:'high'};
  const context=matches.map(match=>text.slice(Math.max(0,match.index-18),match.index+match.length+32)).join(' ');
  const alternative=/(?:任一(?:项)?|任何一项|之一|任选|择一|\bor\b|oder|ou|any\s+(?:one\s+)?of|one\s+of)/iu.test(context);
  const simultaneous=/(?:同时|共同|以及|和|及|与|\band\b|und|et)/iu.test(context) && !alternative;
  return {claimType:'dependent',parentNumbers,dependencyMode:parentNumbers.length>1?(simultaneous?'all':'any'):'all',source:'local_rule',confidence:'high'};
}
export function safeURL(value, requiredURL = false) {
  if (!value && !requiredURL) return '';
  try {
    const u = new URL(value);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) throw new Error();
    return u.href;
  } catch { throw new AppError('请输入有效的 HTTP 或 HTTPS 地址'); }
}
export const companyKey = value => normalize(value).toLocaleLowerCase().replace(/[\p{P}\p{S}\p{Z}]/gu,'');
export const companyWebsiteHost=value=>{
  try{return new URL(String(value || '')).hostname.toLocaleLowerCase().replace(/^www\./,'');}catch{return '';}
};
const companyHostsOverlap=(left,right)=>Boolean(left && right && (left===right || left.endsWith(`.${right}`) || right.endsWith(`.${left}`)));
export function companyIdentityConflict(companies,candidate,excludeId='') {
  const keys=new Set([candidate?.name,...(candidate?.aliases || [])].map(companyKey).filter(Boolean)),websiteHost=companyWebsiteHost(candidate?.website);
  for(const company of companies || []){
    if(company.id===excludeId)continue;
    if([company.name,...(company.aliases || [])].some(name=>keys.has(companyKey(name))))return {company,field:'name'};
    if(companyHostsOverlap(websiteHost,companyWebsiteHost(company.website)))return {company,field:'website'};
  }
  return null;
}
function compactList(value,max=20) {
  const items=Array.isArray(value)?value:String(value || '').split(/[,，、;；\n]/u);
  const seen=new Set();return items.map(item=>String(item).trim().slice(0,100)).filter(item=>{const key=companyKey(item);if(!key || seen.has(key))return false;seen.add(key);return true;}).slice(0,max);
}
export function targetCompany(input,existing={}) {
  if(input.priority!==undefined && !COMPANY_PRIORITIES.includes(input.priority))throw new AppError('厂商监测优先级无效');
  if(input.status!==undefined && !['active','paused'].includes(input.status))throw new AppError('厂商监测状态无效');
  const timestamp=now(), priority=COMPANY_PRIORITIES.includes(input.priority)?input.priority:(existing.priority || 'normal');
  const status=['active','paused'].includes(input.status)?input.status:(existing.status || 'active');
  return {id:existing.id || id(),name:required(input.name ?? existing.name,'厂商名称',200),aliases:compactList(input.aliases ?? existing.aliases),categories:compactList(input.categories ?? existing.categories,8),
    website:safeURL(input.website ?? existing.website),markets:compactList(input.markets ?? existing.markets,12),productLines:compactList(input.productLines ?? existing.productLines,30),
    priority,status,notes:String(input.notes ?? existing.notes ?? '').trim().slice(0,3000),createdAt:existing.createdAt || timestamp,updatedAt:timestamp};
}
export function matchTargetCompany(value,companies=[]) {
  const key=companyKey(value);if(!key)return null;
  return companies.find(company=>[company.name,...(company.aliases || [])].some(name=>companyKey(name)===key)) || null;
}
export function source(input) {
  const text = required(input.text, '证据正文');
  const url=safeURL(input.url);
  const officialStandard=url && /(^|\.)(etsi\.org|3gpp\.org)$/.test(new URL(url).hostname) && /(?:\bTS\s*\d|\bTR\s*\d|specification|standard)/i.test(input.title+' '+url);
  const standardTitle=/^\s*(?:3GPP|ETSI|IEEE)\s*(?:TS|TR|Std|802\.)/i.test(input.title || '');
  return { id: id(), title: required(input.title, '资料标题', 300), url: safeURL(input.url), text,
    kind: (officialStandard || standardTitle || input.kind==='standard_reference')?'standard_reference':input.kind || 'user_document', locator: String(input.locator || '').slice(0,300),
    capturedAt: now(), sha256: digest(text), fileId: input.fileId || null,
    documentType:EVIDENCE_TYPES.includes(input.documentType)?input.documentType:null,evidenceDocumentId:input.evidenceDocumentId || null };
}

export function newEvidenceDocument(input) {
  const documentType=EVIDENCE_TYPES.includes(input.documentType)?input.documentType:'other';
  const snapshot=source({title:input.title,text:input.text,url:input.url,locator:input.locator,fileId:input.fileId,documentType});
  const timestamp=now();
  return {id:id(),title:snapshot.title,documentType,company:required(input.company,'厂商名称',200),productName:required(input.productName,'产品名称',200),
    model:required(input.model,'产品型号',200),version:String(input.version || '待核实').trim().slice(0,100) || '待核实',market:String(input.market || '待核实').trim().slice(0,100) || '待核实',
    url:snapshot.url,text:snapshot.text,locator:snapshot.locator,fileId:snapshot.fileId,sha256:snapshot.sha256,capturedAt:snapshot.capturedAt,
    screening:[],attachments:[],intakeStatus:'pending',intakeHistory:[],intakeProjectIds:[],firstConfirmedBy:'',firstConfirmedAt:null,createdAt:timestamp,updatedAt:timestamp};
}

const COMMON_TERMS=new Set(['the','and','for','with','from','that','this','一种','所述','包括','根据','用于','进行','以及','其中','方法','装置','系统','设备']);
const GENERIC_FEATURE_LABEL=/^(?:主题名称|引用基础|引用关系|特征引导语|技术领域|背景技术|应用主体(?:与下行信道)?|特征名称|前序部分|权利要求|方法|装置|设备|系统|步骤|模块|单元)$/iu;
const CLAIM_BOILERPLATE=/(?:一种|所述|根据权利要求\s*\d+(?:\s*[-—–至到~～、,，和或及]\s*\d+)*|其特征在于|包括|包含|用于|被配置为|配置成|其中|的方法|的装置|的设备|的系统)/giu;

export function featureRelationGroup(feature={}) {
  const value=`${feature.label || ''} ${feature.text || ''}`;
  if(/(?:条件|当|响应于|若|判断|确定是否|满足)/u.test(value))return '触发条件';
  if(/(?:接收|获取|检测|监听|读取|采集)/u.test(value))return '接收/获取';
  if(/(?:降低|低于|小于|节能|能耗|能效|输出|报告|反馈|结果|执行|切换)/u.test(value))return '结果/动作';
  if(/(?:配置|设定|参数|资源|能力|属性|功率|天线数|天线端口|时频)/u.test(value))return '配置/参数';
  if(/(?:测量|计算|确定|选择|生成|处理|估计|解码|编码)/u.test(value))return '处理/判定';
  if(/(?:发送|传输|上报|指示|通知|广播|下发)/u.test(value))return '发送/指示';
  if(/(?:调度|控制)/u.test(value))return '结果/动作';
  return '其他技术限定';
}

export function isUsefulPatentFeature(feature={}) {
  const label=String(feature.label || '').trim(),text=String(feature.text || '').trim();
  if(!label || !text || GENERIC_FEATURE_LABEL.test(label))return false;
  const compact=normalize(text).replace(CLAIM_BOILERPLATE,'').replace(/[\p{P}\p{S}]/gu,'');
  return compact.length>=4;
}

function featureFingerprint(feature={}) {
  return normalize(feature.text || '').toLocaleLowerCase().replace(CLAIM_BOILERPLATE,'').replace(/[\p{P}\p{S}]/gu,'').slice(0,360);
}

// Convert the legal claim decomposition into a compact engineering feature set.
// Generic headings and repeated method/device wording add token cost without
// increasing recall, so they are removed before local and model matching.
export function patentTechnicalFeatures(project={}) {
  const seenIds=new Set(),seenFingerprints=new Set(),result=[];
  for(const claim of project.claims || [])for(const feature of claim.features || []){
    if(!isUsefulPatentFeature(feature))continue;
    const fingerprint=featureFingerprint(feature),labelKey=normalize(feature.label).toLocaleLowerCase();
    if(seenIds.has(feature.id) || (fingerprint.length>=8 && seenFingerprints.has(fingerprint)))continue;
    seenIds.add(feature.id);if(fingerprint.length>=8)seenFingerprints.add(fingerprint);
    const parentNumbers=[...(claim.parentNumbers || [])],claimType=parentNumbers.length?'dependent':'independent';
    result.push({...feature,claimId:claim.id,claimNumber:claim.number,claimType,parentNumbers,dependencyMode:claim.dependencyMode || 'all',relationGroup:featureRelationGroup(feature),labelKey});
  }
  return result;
}

function recallTerms(feature) {
  const nativeLatin=[...(`${feature.label} ${feature.text}`).toLowerCase().matchAll(/[a-z][a-z0-9-]{1,}/g)].map(match=>match[0]).filter(term=>!COMMON_TERMS.has(term));
  const latin=[...nativeLatin,...engineeringConceptTerms(feature.label,feature.text).map(value=>value.toLocaleLowerCase())];
  const han=[];
  for(const match of feature.label.matchAll(/[\p{Script=Han}]{2,}/gu)){
    const value=match[0];
    if(value.length<=8)han.push(value);
    for(let size=2;size<=Math.min(4,value.length);size++)for(let i=0;i<=value.length-size;i++)han.push(value.slice(i,i+size));
  }
  return {latin:[...new Set(latin)],han:[...new Set(han.filter(x=>!COMMON_TERMS.has(x)))]};
}

// This is a deterministic, conservative first-pass recall layer. It ranks which
// patents deserve model analysis; it never becomes claim-chart evidence itself.
export function screenEvidence(document, projects) {
  const text=String(document.text || ''), lower=text.toLowerCase(), compact=normalize(text);
  const ranked=projects.filter(project=>!project.isDemo && project.claimsApproved && project.claims?.length).flatMap(project=>{
    const features=patentTechnicalFeatures(project), matched=[], signals=[],relationGroups=new Set(),independentClaims=new Set(),dependentClaims=new Set();
    for(const feature of features){
      const label=normalize(feature.label), terms=recallTerms(feature);
      const exact=label.length>=4 && compact.includes(label);
      const latin=terms.latin.filter(term=>lower.includes(term));
      const han=terms.han.filter(term=>compact.includes(term));
      if(exact || latin.length || han.length>=2){
        matched.push(feature.id);
        (feature.claimType==='dependent'?dependentClaims:independentClaims).add(feature.claimNumber);
        relationGroups.add(feature.relationGroup);
        signals.push(...(exact?[feature.label]:[]),...latin,...han.filter(term=>term.length>=3));
      }
    }
    if(!matched.length)return [];
    const coverage=matched.length/features.length, uniqueSignals=[...new Set(signals)].slice(0,8);
    const previous=document.screening?.find(row=>row.projectId===project.id);
    return [{projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:Math.min(99,Math.round(coverage*70+Math.min(uniqueSignals.length,6)*5)),
      matchedFeatures:matched.length,totalFeatures:features.length,matchedFeatureIds:matched,matchedRelationGroups:[...relationGroups],relationGroupCoverage:relationGroups.size,
      matchedIndependentClaimNumbers:[...independentClaims],matchedDependentClaimNumbers:[...dependentClaims],
      signals:uniqueSignals,status:previous?.status || 'candidate',screenedAt:now(),matchingVersion:'hybrid-passage-v3'}];
  }).sort((a,b)=>b.score-a.score || b.matchedFeatures-a.matchedFeatures);
  for(const attachment of document.attachments || []){
    if(ranked.some(row=>row.projectId===attachment.projectId))continue;
    const project=projects.find(item=>item.id===attachment.projectId && !item.isDemo);if(!project)continue;
    const features=patentTechnicalFeatures(project);
    ranked.push({projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:0,matchedFeatures:0,totalFeatures:features.length,
      matchedFeatureIds:[],signals:[],status:'attached',screenedAt:now()});
  }
  return ranked;
}

// Feature quotations remain verbatim. Full coverage and dependency checks are code-enforced.
export function validateClaims(input, patentText, options={}) {
  if (!Array.isArray(input) || !input.length || input.length > 100) throw new AppError('需提供 1–100 项权利要求');
  const nums = new Set();
  const claims = input.map((c, index) => {
    const number = String(c.number || index+1);
    if (!/^\d{1,3}$/.test(number) || nums.has(number)) throw new AppError('权利要求编号须为唯一的数字');
    nums.add(number);
    const text = required(c.text, '权利要求原文');
    const prefix=text.match(/^[ \t]*(\d{1,3})[.、．)）](?!\d)/);
    if(prefix && prefix[1]!==number)throw new AppError(`权利要求 ${number} 的编号与原文不一致`);
    if (!normalize(patentText).includes(normalize(text))) throw new AppError(`权利要求 ${number} 的原文不在导入文本中，请核对`);
    if (!Array.isArray(c.features) || !c.features.length || c.features.length > 40) throw new AppError(`权利要求 ${number} 需包含 1–40 个技术特征`);
    const features = c.features.map((f,j) => {
      const quote = required(f.text, '特征原文', 8000);
      if (!normalize(text).includes(normalize(quote))) throw new AppError(`权利要求 ${number} 的特征 ${j+1} 无法回溯到原文`);
      return {id:`C${number}-F${j+1}`, label: required(f.label || quote, '特征名称', 8000).slice(0,100), text:quote};
    });
    let remainder = normalize(text);
    for (const f of [...features].sort((a,b)=>b.text.length-a.text.length)) remainder = remainder.replace(normalize(f.text), '');
    remainder = remainder.replace(/^[\d.、．]+/, '').replace(/[\p{P}\p{Z}]/gu, '');
    const inferred=inferClaimDependency(text,number);
    const parentNumbers = Array.isArray(c.parentNumbers) ? [...new Set(c.parentNumbers.map(String).filter(Boolean))] : inferred.parentNumbers;
    const dependencyMode = parentNumbers.length > 1 ? String(c.dependencyMode || '') : 'all';
    if (parentNumbers.length > 1 && !['any','all'].includes(dependencyMode)) throw new AppError(`权利要求 ${number} 的多项引用需指定 any（择一）或 all（同时）`);
    return {id:`C${number}`, number, text,claimType:parentNumbers.length?'dependent':'independent',parentNumbers,dependencyMode,
      dependencySource:String(c.dependencySource || (parentNumbers.join(',')===inferred.parentNumbers.join(',') && dependencyMode===inferred.dependencyMode?'local_rule':'manual')).slice(0,30),features,
      coverageWarning: remainder ? `拆解尚未覆盖的原文：${remainder.slice(0,400)}` : ''};
  });
  // Use the same locally validated sequence as the splitter. A raw numbered
  // marker such as "103、第一处理单元" inside claim 1 is a component reference,
  // not an omitted claim 103.
  if(options.requireAll!==false){const originalNumbers=splitPatentClaims(patentText).map(claim=>claim.number);for(const number of originalNumbers)if(!nums.has(number))throw new AppError(`导入文本中的权利要求 ${number} 未被拆解，请核对完整性`);}
  for (const c of claims) {
    for (const p of c.parentNumbers) if (!nums.has(p) || Number(p) >= Number(c.number)) throw new AppError(`权利要求 ${c.number} 的引用 ${p} 无效，请一并导入被引用的在先权利要求`);
    // A dependency mentioned in the text must be represented, including ranges.
    const mentions = [...c.text.matchAll(/(?:权利要求|claims?)\s*(\d+(?:\s*(?:[-—–至到~～、,，和或及]|and|or)\s*\d+)*)/gi)];
    for (const m of mentions) {
      const dependencies=new Set([...m[1].matchAll(/\d+/g)].map(n=>Number(n[0])));
      for(const range of m[1].matchAll(/(\d+)\s*[-—–至到~～]\s*(\d+)/g)){
        const start=Number(range[1]),end=Number(range[2]);
        if(end<start || end-start>30)throw new AppError('权利要求引用范围异常');
        for(let n=start;n<=end;n++)dependencies.add(n);
      }
      for(const n of dependencies)if(n < Number(c.number) && !c.parentNumbers.includes(String(n))) throw new AppError(`权利要求 ${c.number} 可能遗漏引用 ${n}，请核对从属关系`);
    }
  }
  return claims;
}

// Multiple dependent claims are alternatives, not a union of every parent limitation.
export function claimVariants(claims, number, visiting = new Set()) {
  if(visiting.has(number)) throw new AppError('权利要求存在循环引用');
  const c = claims.find(c => c.number === number);
  if(!c) throw new AppError('找不到被引用的权利要求');
  const next = new Set([...visiting, number]);
  if(!c.parentNumbers.length) return [{label:`权利要求 ${number}`, features:c.features, warnings:c.coverageWarning ? [c.coverageWarning] : []}];
  const parents = c.parentNumbers.map(p=>claimVariants(claims,p,next));
  let bases;
  if(c.dependencyMode === 'any') bases = parents.flat();
  else {
    bases = [{label:'', features:[], warnings:[]}];
    for(const variants of parents) bases = bases.flatMap(b=>variants.map(v=>({label:[b.label,v.label].filter(Boolean).join(' + '),features:[...b.features,...v.features],warnings:[...b.warnings,...v.warnings]})));
  }
  if(bases.length > 64) throw new AppError('从属权利要求组合过多，请缩小范围');
  return bases.map(b=>({label:`权利要求 ${number} → ${b.label}`,features:[...new Map([...b.features,...c.features].map(f=>[f.id,f])).values()],warnings:[...b.warnings,...(c.coverageWarning?[c.coverageWarning]:[])]}));
}

export function validateMappings(raw, claims, product) {
  const rows = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  for(const r of rows) {
    if(seen.has(r.featureId)) throw new AppError('模型返回了重复技术特征，请重新分析');
    seen.add(r.featureId);
  }
  return claims.flatMap(c=>c.features.map(f=>{
    const r = rows.find(r=>r.featureId === f.id) || {};
    let status = STATUSES.includes(r.status) ? r.status : 'unknown';
    const rejected = [];
    const evidence = (Array.isArray(r.evidence) ? r.evidence : []).flatMap(e=>{
      const s = product.sources.find(s=>s.id === e.sourceId);
      const quote = typeof e.quote === 'string' ? e.quote.trim() : '';
      if(!s || normalize(quote).length < 4 || !normalize(s.text).includes(normalize(quote))) {
        rejected.push('存在无法在该产品资料中核验的引用，已移除'); return [];
      }
      return [{sourceId:s.id, quote, locator:String(e.locator || s.locator || '').slice(0,200)}];
    });
    if(status !== 'unknown' && !evidence.length) { status = 'unknown'; rejected.push('缺少有效引用，判断已降为待补证'); }
    const sourceKinds=evidence.map(e=>product.sources.find(s=>s.id===e.sourceId)?.kind);
    if(status!=='unknown' && sourceKinds.length && sourceKinds.every(k=>k==='standard_reference')){
      status='unknown';rejected.push('仅有标准规范，不能证明该型号实现了此特征');
    } else if(['direct','contradictory'].includes(status) && sourceKinds.includes('standard_reference')){
      status='indirect';rejected.push('部分论据来自标准规范，需以该型号的实现资料独立核验');
    }
    if(['direct','contradictory'].includes(status) && evidence.every(e=>product.sources.find(s=>s.id===e.sourceId)?.kind === 'search_excerpt')) {
      status = 'indirect'; rejected.push('仅有搜索摘要，需核查完整资料');
    }
    return {id:`${product.id}:${f.id}`,productId:product.id,claimId:c.id,featureId:f.id,status,evidence,
      reason:String(r.reason || '现有资料不足以比对该特征。').slice(0,3000),
      gap:String(r.gap || (status==='unknown'?'获取能够披露该技术特征的资料。':'')).slice(0,1500),
      validationNotes:[...new Set(rejected)],review:null,analyzedAt:now()};
  }));
}

export function productSummary(project, product) {
  const rows = project.mappings.filter(m=>m.productId===product.id);
  const counts = Object.fromEntries(STATUSES.map(s=>[s,rows.filter(r=>(r.review?.status || r.status)===s).length]));
  const variants = project.claims.flatMap(c=>claimVariants(project.claims,c.number).map(v=>{
    const matches=v.features.map(f=>rows.find(r=>r.featureId===f.id));
    const statuses=matches.map(r=>r?.review?.status || r?.status || 'unknown');
    return {claimNumber:c.number,label:v.label,featureIds:v.features.map(f=>f.id),total:v.features.length,direct:statuses.filter(s=>s==='direct').length,
      complete:statuses.every(s=>s==='direct') && !v.warnings.length,
      contradictory:statuses.includes('contradictory'),warnings:v.warnings};
  }));
  const best = [...variants].sort((a,b)=>Number(b.complete)-Number(a.complete) || (b.direct/b.total)-(a.direct/a.total))[0];
  const complete = variants.some(v=>v.complete);
  return {counts,variants,best,reviewed:rows.filter(r=>r.review).length,total:rows.length,
    priority:complete?'priority':counts.contradictory?'conflict':'evidence',
    label:complete?'优先人工复核':counts.contradictory?'核查相反证据':'继续补证',
    coverage:best ? Math.round(best.direct/best.total*100):0};
}

export function newProject(input) {
  const timestamp = now();
  const type = input.patentType || 'invention';
  if(!['invention','utility'].includes(type)) throw new AppError('首版支持发明和实用新型专利');
  return {id:id(), title:required(input.title,'项目名称',160),patentNumber:String(input.patentNumber || '').slice(0,100),
    jurisdiction:required(input.jurisdiction || '中国','目标市场',100),patentType:type,technicalFocus:String(input.technicalFocus || '无线通信').slice(0,150),reviewTheme:'',reviewOwner:'',
    legalStatus:'unverified',legalNote:'',legalCheckedAt:null,claimText:required(input.claimText,'权利要求原文'),
    claimsApproved:false,claimsApprovedAt:null,claimsApprovedBy:'',claims:[],products:[],mappings:[],mappingHistory:[],searchPlan:[],isDemo:false,
    createdAt:timestamp,updatedAt:timestamp,fileId:input.fileId || null};
}

export function resetClaimsApproval(project) {
  project.claimsApproved=false;project.claimsApprovedAt=null;project.claimsApprovedBy='';return project;
}

// Compare claim units by their legal claim number and locked source text. A
// manual correction to one claim must not discard valid decompositions for all
// other claims. Changed/removed claim mappings are archived, while unaffected
// feature mappings remain available for later review.
export function reconcileClaimText(project,nextText,reason='手工修改权利要求原文') {
  const previousText=project.claimText,previousSource=splitPatentClaims(previousText),nextSource=splitPatentClaims(nextText),previousByNumber=new Map(previousSource.map(claim=>[claim.number,claim])),parsedByNumber=new Map((project.claims || []).map(claim=>[claim.number,claim]));
  const preserved=[],changedNumbers=[],addedNumbers=[],unchangedNumbers=[];
  for(const claim of nextSource){
    const previous=previousByNumber.get(claim.number),parsed=parsedByNumber.get(claim.number),sameText=Boolean(previous && normalize(previous.text)===normalize(claim.text));
    if(sameText)unchangedNumbers.push(claim.number);else if(previous)changedNumbers.push(claim.number);else addedNumbers.push(claim.number);
    const traceable=Boolean(sameText && parsed && normalize(parsed.text)===normalize(claim.text) && (parsed.features || []).length && parsed.features.every(feature=>normalize(claim.text).includes(normalize(feature.text))));
    if(traceable){const dependency=inferClaimDependency(claim.text,claim.number);preserved.push({...parsed,text:claim.text,claimType:dependency.claimType,parentNumbers:dependency.parentNumbers,dependencyMode:dependency.dependencyMode,dependencySource:'local_rule'});}
  }
  const nextNumbers=new Set(nextSource.map(claim=>claim.number)),removedNumbers=previousSource.filter(claim=>!nextNumbers.has(claim.number)).map(claim=>claim.number),invalidNumbers=new Set([...changedNumbers,...removedNumbers]),affectedClaims=(project.claims || []).filter(claim=>invalidNumbers.has(claim.number)),affectedMappings=(project.mappings || []).filter(mapping=>invalidNumbers.has(String(mapping.claimId || '').replace(/^C/u,'')) || invalidNumbers.has(String(mapping.featureId || '').match(/^C(\d+)-/u)?.[1] || ''));
  if(affectedMappings.length){project.mappingHistory ||= [];project.mappingHistory.push({archivedAt:now(),reason,claims:structuredClone(affectedClaims),mappings:structuredClone(affectedMappings)});}
  project.mappings=(project.mappings || []).filter(mapping=>!affectedMappings.some(affected=>affected.id===mapping.id));
  project.claimTextHistory=[...(project.claimTextHistory || []),{archivedAt:now(),reason,claimText:previousText,claims:structuredClone(project.claims || []),claimsApproved:Boolean(project.claimsApproved),claimsApprovedAt:project.claimsApprovedAt || null,claimsApprovedBy:project.claimsApprovedBy || '',importSource:project.importSource || null}].slice(-10);
  project.claimText=nextText;project.claims=preserved;project.searchPlan=[];resetClaimsApproval(project);
  const preservedNumbers=preserved.map(claim=>claim.number),preservedSet=new Set(preservedNumbers),pendingNumbers=nextSource.filter(claim=>!preservedSet.has(claim.number)).map(claim=>claim.number);
  return {total:nextSource.length,preservedNumbers,pendingNumbers,changedNumbers,addedNumbers,removedNumbers,unchangedNumbers,archivedMappings:affectedMappings.length};
}

export function archiveMappings(project, reason, productId=null) {
  const mappings=project.mappings.filter(m=>!productId || m.productId===productId);
  if(mappings.length){project.mappingHistory ||= [];project.mappingHistory.push({archivedAt:now(),reason,claims:project.claims,mappings});}
  project.mappings=productId?project.mappings.filter(m=>m.productId!==productId):[];
}
