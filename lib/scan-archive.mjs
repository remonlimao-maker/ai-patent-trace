import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, parse, resolve } from 'node:path';
import { AppError, now } from './domain.mjs';

const safeSegment=(value,fallback='untitled')=>{
  const cleaned=String(value || '').normalize('NFKC').replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g,'_').replace(/\s+/g,' ').trim().replace(/[. ]+$/g,'').slice(0,100);
  return cleaned || fallback;
};
const ensureDirectory=path=>{mkdirSync(path,{recursive:true,mode:0o700});chmodSync(path,0o700);};
const writeText=(path,value)=>{writeFileSync(path,String(value ?? ''),{encoding:'utf8',mode:0o600});chmodSync(path,0o600);};
const writeJSON=(path,value)=>{const temporary=`${path}.tmp`;writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{encoding:'utf8',mode:0o600});chmodSync(temporary,0o600);renameSync(temporary,path);chmodSync(path,0o600);};
const readJSON=(path,fallback)=>{try{return JSON.parse(readFileSync(path,'utf8'));}catch{return fallback;}};
const sourceLabels={official_document:'厂商官方资料',manual:'产品说明书 / 数据表',whitepaper:'技术白皮书',teardown:'拆解 / 逆向报告',expert_blog:'专家 / 工程博客',certification:'认证 / 测试报告',standard:'标准 / 规范',technical_media:'技术媒体 / 会议资料'};
const cleanLine=value=>String(value || '').replace(/\s+/g,' ').trim();
const mdText=value=>cleanLine(value).replace(/([\\`*_{}\[\]<>#+|])/g,'\\$1');
const mdCell=value=>mdText(value).replace(/\|/g,'\\|').slice(0,240);
const sourceLink=(url,fileName='')=>url?`[打开原始网页](<${String(url).replace(/>/g,'%3E')}>) · \`${String(url).replace(/`/g,'%60')}\``:fileName?`团队上传文档：${mdText(fileName)}（原件保存在本目录）`:'未提供公开网址';

function overlapTerms(value){
  const text=cleanLine(value).toLocaleLowerCase(),terms=new Set();
  for(const match of text.matchAll(/[a-z0-9][a-z0-9._/+:-]{2,}/g))if(!['the','and','for','with','from','that','this','into','wherein'].includes(match[0]))terms.add(match[0]);
  for(const match of text.matchAll(/[\p{Script=Han}]{2,}/gu)){const word=match[0];for(let i=0;i<word.length-1;i++)terms.add(word.slice(i,i+2));}
  return terms;
}
function sourceExcerpts(item,candidate){
  const decision=item.patentStates?.[candidate?.projectId]?.triage || (item.triage?.patentProjectIds?.includes(candidate?.projectId)?item.triage:null);
  const approved=Boolean(candidate?.projectId && decision?.provider==='dual_agent' && decision?.decision==='approve'),verified=approved?(decision.quotes || []).map(cleanLine).filter(Boolean):[];
  if(verified.length)return {kind:'双 Agent 已核验的公开资料原文',values:[...new Set(verified)].slice(0,4)};
  const needles=overlapTerms([...(candidate?.signals || []),item.title,item.company,decision?.productName,decision?.model].filter(Boolean).join(' ')),units=String(item.text || '').split(/\n{2,}|(?<=[。！？.!?;；])\s*/u).map(cleanLine).filter(value=>value.length>=24);
  const ranked=units.map((value,index)=>{const terms=overlapTerms(value);let score=0;for(const term of needles)if(terms.has(term))score++;return {value:value.slice(0,900),score,index};}).sort((a,b)=>b.score-a.score || a.index-b.index);
  const selected=ranked.filter(row=>row.score>0).slice(0,4);return {kind:'系统从公开资料中提取的相似文本（需人工核对）',values:(selected.length?selected:ranked.slice(0,2)).map(row=>row.value)};
}
function assessmentFor(item,candidate){
  const decision=item.patentStates?.[candidate?.projectId]?.triage || (item.triage?.patentProjectIds?.includes(candidate?.projectId)?item.triage:null);
  const approved=Boolean(candidate?.projectId && decision?.provider==='dual_agent' && decision?.decision==='approve');
  if(approved)return {label:decision.tier==='high'?'双 Agent 通过 · 高优先疑似线索':'双 Agent 通过 · 疑似线索',reason:cleanLine(decision.reason),gaps:decision.gaps || []};
  if(candidate?.analysisLevel==='feature')return {label:'特征级相似候选 · 尚未通过双 Agent',reason:`公开资料与本专利的 ${candidate.matchedFeatures || 0} 项技术特征形成相似召回，初筛分 ${Number(candidate.score) || 0}。需要逐项核对产品原文和全部必要限定。`,gaps:['核对具体产品、型号和版本','核对每项必要技术特征是否被公开资料直接披露','由专利工程师或律师形成最终意见']};
  if(candidate)return {label:'专利全文相似候选 · 待拆解',reason:`公开资料与本专利权利要求原文存在文本相似，初筛分 ${Number(candidate.score) || 0}。当前专利尚未完成特征拆解，因此只能作为调查线索，不能判断权利要求是否被完整覆盖。`,gaps:['完成独立权利要求技术特征拆解','核对相似文本是否对应同一产品实现','逐项检查全部必要限定']};
  return {label:'无线通信公开资料 · 尚未匹配专利',reason:'资料通过来源质量门禁，但当前专利库尚未召回明确候选。',gaps:['补充或完善专利权利要求文本','重新建立向量索引并比对']};
}
function humanClueMarkdown(item,patent,candidate,assessment,excerpts){
  const signals=(candidate?.signals || []).map(cleanLine).filter(Boolean),gaps=(assessment.gaps || []).map(cleanLine).filter(Boolean);
  return [`# 疑似侵权线索说明`,``,`> **${assessment.label}**。本文件是 AI 辅助调查线索，不构成专利侵权法律结论。`,``,`## 一眼看懂`,``,`- 候选专利：**${mdText(patent.patentNumber || patent.title || '尚未匹配')}**${patent.title?` · ${mdText(patent.title)}`:''}`,
    `- 公开资料：**${mdText(item.title || '未命名资料')}**`,`- 厂商：${mdText(item.company || '待核实')}`,
    `- 资料类型：${mdText(sourceLabels[item.sourceType] || item.sourceType || '公开技术资料')}`,
    `- 原始链接：${sourceLink(item.url,item.fileName)}`,
    `- 采集时间：${item.capturedAt || '未记录'}`,
    `- 文本哈希：\`${item.sha256 || ''}\``,``,`## 为什么可能相关`,``,assessment.reason || '尚无自动说明。','',
    `## 对应的专利内容或特征`,``,...(signals.length?signals.map(value=>`- ${mdText(value)}`):['- 当前没有可展示的专利特征或原文片段。']),'',
    `## ${excerpts.kind}`,'',...(excerpts.values.length?excerpts.values.map(value=>`> ${String(value).replace(/\n/g,'\n> ')}`):['> 暂未提取到可读的相关原文，请打开完整正文核对。']),'',
    `## 仍需人工核查`,``,...(gaps.length?gaps.map(value=>`- ${mdText(value)}`):['- 核对产品、型号、版本、发布时间和适用市场。','- 逐项核对权利要求的全部必要技术特征。']),'',
    `## 原始材料`,``,`- [疑似相关原文](./01-疑似相关原文.txt)`,`- [原始网址](./02-原始链接.txt)`,`- [完整网页正文](./03-完整网页正文.txt)`,`- 机器审计文件仍保留在本目录的 JSON 文件中。`,''].join('\n');
}
function patentSummaryMarkdown(patent,index){
  const lines=[`# ${mdText(patent.patentNumber || patent.title || '候选专利')} · 疑似侵权线索汇总`,'',`- 专利名称：${mdText(patent.title || '待补充')}`,`- 线索数量：${index.clues.length}`,`- 最近更新：${index.updatedAt}`,'','> 本汇总用于快速阅读和分派复核，不构成侵权法律结论。请以原始链接、网页正文和最终权利要求解释为准。','','## 线索',''];
  for(const entry of index.clues)lines.push(`### ${mdText(entry.title)}`,'',`- 判断级别：**${mdText(entry.assessmentLabel || '候选线索')}**`,`- 疑似说明：${mdText(entry.reason || '待人工核对')}`,`- 原始链接：${sourceLink(entry.url)}`,`- [打开这条线索的可读说明](./${entry.directory}/00-疑似侵权线索说明.md)`,'');
  return lines.join('\n');
}
function rootOverviewMarkdown(catalog){
  const lines=['# AI Patent Trace · 扫描归档总览','','> 从这里开始阅读。每条线索均保留疑似说明、公开资料原文、原始链接和对应专利内容；它们是调查材料，不是侵权法律结论。','',`- 扫描资料：${catalog.documents.length} 份`,`- 最近更新：${catalog.updatedAt}`,'','## 使用方法','','1. 先看下方资料及其候选专利。','2. 点击“可读线索说明”，核对疑似描述、对应专利内容和公开资料原文。','3. 点击原始链接核验网页、具体产品、型号、版本和发布时间。','4. 专利完成特征拆解后重新扫描归档，才能升级为逐项特征级线索。','','## 全部扫描资料',''];
  for(const document of catalog.documents){lines.push(`### ${mdText(document.title)}`,'',`- 厂商：${mdText(document.company || '待核实')}`,`- 原始链接：${sourceLink(document.url)}`,'- 对应候选专利：');for(const copy of document.copies || [])lines.push(`  - **${mdText(copy.patentNumber || copy.title || '未匹配')}** · [可读线索说明](./${copy.directory}/00-疑似侵权线索说明.md)`);lines.push('');}
  return lines.join('\n');
}

export function scanArchiveRoot(directory){
  const value=String(directory || '').trim();
  if(!value)throw new AppError('请填写扫描归档的绝对文件夹路径');
  if(value.includes('\0') || value.length>1000)throw new AppError('扫描归档文件夹路径无效');
  if(!isAbsolute(value))throw new AppError('扫描归档必须使用绝对路径，例如 /Users/name/Documents/Patent Evidence');
  const root=resolve(value);if(root===parse(root).root)throw new AppError('不能把磁盘根目录设为扫描归档文件夹');
  return root;
}
export function ensureScanArchiveRoot(directory){const root=scanArchiveRoot(directory);ensureDirectory(root);ensureDirectory(join(root,'patents'));return root;}

function patentFor(store,candidate){
  if(!candidate?.projectId)return {projectId:'unmatched',patentNumber:'未匹配',title:'尚未召回候选专利'};
  try{const project=store.project(candidate.projectId);return {projectId:project.id,patentNumber:project.patentNumber || candidate.patentNumber || '',title:project.title || candidate.title || ''};}
  catch{return {projectId:candidate.projectId,patentNumber:candidate.patentNumber || '',title:candidate.title || ''};}
}

function saveCopy(root,store,item,candidate){
  const patent=patentFor(store,candidate),patentDirectory=`${safeSegment(patent.patentNumber || patent.title,'patent')}_${safeSegment(String(patent.projectId).slice(0,8),'unknown')}`;
  const clueDirectory=`scan_${safeSegment(String(item.id).slice(0,8),'item')}_${safeSegment(String(item.sha256).slice(0,12),'snapshot')}`,directory=join(root,'patents',patentDirectory,'clues',clueDirectory);
  const assessment=assessmentFor(item,candidate),excerpts=sourceExcerpts(item,candidate);
  ensureDirectory(directory);writeText(join(directory,'00-疑似侵权线索说明.md'),humanClueMarkdown(item,patent,candidate,assessment,excerpts));writeText(join(directory,'01-疑似相关原文.txt'),excerpts.values.join('\n\n---\n\n'));writeText(join(directory,'02-原始链接.txt'),item.url?`${item.url}\n`:'');writeText(join(directory,'03-完整网页正文.txt'),item.text || '');
  writeText(join(directory,'content.txt'),item.text || '');writeText(join(directory,'source-link.txt'),item.url?`${item.url}\n`:'');
  const metadata={schemaVersion:1,archiveType:'AI Patent Trace 自动扫描归档',legalConclusion:false,patent,source:{id:item.id,title:item.title,url:item.url,canonicalUrl:item.canonicalUrl,domain:item.domain,kind:item.kind,fileId:item.fileId || null,fileName:item.fileName || '',sourceType:item.sourceType,lane:item.lane,query:item.query,targetCompanyId:item.targetCompanyId,company:item.company,inScope:item.inScope,publishedDate:item.publishedDate,capturedAt:item.capturedAt,firstSeenAt:item.firstSeenAt,lastSeenAt:item.lastSeenAt,sha256:item.sha256},evidenceQuality:item.evidenceQuality || null,triage:item.patentStates?.[candidate?.projectId]?.triage || null,candidate:candidate || null,savedAt:now()};
  if(item.fileId){
    let uploaded=null;try{uploaded=store.file(item.fileId);}catch{/* The text snapshot remains available if the original file is absent. */}
    if(uploaded){const source=join(store.directory,'files',`${uploaded.id}.blob`),extension=extname(uploaded.name || '').toLowerCase().replace(/[^.a-z0-9]/g,'').slice(0,10),target=join(directory,`original-upload${extension || '.blob'}`);if(existsSync(source) && !existsSync(target)){copyFileSync(source,target);chmodSync(target,0o600);}metadata.originalUpload={name:uploaded.name,type:uploaded.type,size:uploaded.size,sha256:uploaded.sha256};}
  }
  writeJSON(join(directory,'metadata.json'),metadata);writeJSON(join(directory,'patent-screening.json'),item.screening || []);writeJSON(join(directory,'agent-assessments.json'),item.agentAssessments || []);
  const patentRoot=join(root,'patents',patentDirectory),indexPath=join(patentRoot,'index.json'),index=readJSON(indexPath,{schemaVersion:1,patent,updatedAt:null,clues:[]}),clue={id:`${item.id}:${item.sha256}`,title:item.title,url:item.url || '',sourceType:item.sourceType,company:item.company || '',capturedAt:item.capturedAt,savedAt:metadata.savedAt,sha256:item.sha256,directory:join('clues',clueDirectory),candidateScore:Number(candidate?.score) || 0,analysisLevel:candidate?.analysisLevel || 'unmatched',assessmentLabel:assessment.label,reason:assessment.reason,patentSignals:candidate?.signals || [],sourceExcerpts:excerpts.values};
  const position=index.clues.findIndex(entry=>entry.id===clue.id);if(position>=0)index.clues[position]=clue;else index.clues.push(clue);index.clues.sort((a,b)=>String(b.capturedAt).localeCompare(String(a.capturedAt)));index.updatedAt=now();writeJSON(indexPath,index);
  const summary=patentSummaryMarkdown(patent,index);writeText(join(patentRoot,'00-疑似侵权线索汇总.md'),summary);writeText(join(patentRoot,'README.md'),summary);
  return {projectId:patent.projectId,patentNumber:patent.patentNumber,title:patent.title,directory:join('patents',patentDirectory,'clues',clueDirectory),assessmentLabel:assessment.label};
}

export function archiveScanItem(store,item,config){
  if(!config?.archiveFocused || item?.evidenceQuality?.accepted===false)return null;
  const candidates=(item.screening || []).filter(candidate=>candidate.projectId && ['candidate','attached'].includes(candidate.status));if(!candidates.length)return null;
  const root=ensureScanArchiveRoot(config.archiveDirectory);
  const copies=candidates.map(candidate=>saveCopy(root,store,item,candidate));
  const catalogPath=join(root,'catalog.json'),catalog=readJSON(catalogPath,{schemaVersion:1,updatedAt:null,documents:[]}),entry={id:item.id,title:item.title,url:item.url || '',company:item.company || '',sourceType:item.sourceType,capturedAt:item.capturedAt,sha256:item.sha256,copies};
  const position=catalog.documents.findIndex(document=>document.id===item.id && document.sha256===item.sha256);if(position>=0)catalog.documents[position]=entry;else catalog.documents.push(entry);catalog.documents.sort((a,b)=>String(b.capturedAt).localeCompare(String(a.capturedAt)));catalog.updatedAt=now();writeJSON(catalogPath,catalog);writeText(join(root,'00-打开这里-归档总览.md'),rootOverviewMarkdown(catalog));
  return {rootPath:root,copies:copies.length,archivedAt:catalog.updatedAt};
}
