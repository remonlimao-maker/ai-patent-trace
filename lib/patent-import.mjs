import { basename, extname } from 'node:path';
import { claimSetCandidates, normalize, splitPatentClaims } from './domain.mjs';

export const patentKey=value=>String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g,'');

function detectPatentNumber(text,name) {
  const sample=`${String(text || '').slice(0,12000)}\n${name}`;
  const international=/\b(CN|US|EP|WO|JP|KR)[ \t.,-]*([0-9][0-9.,\/-]{5,18})[ \t]*([A-Z]\d?)?\b/gi;
  const candidates=[...sample.matchAll(international)].map(match=>{
    const digits=match[2].replace(/[ \t,.-]/g,'');
    return `${match[1].toUpperCase()}${digits}${(match[3] || '').toUpperCase()}`;
  });
  if(candidates.length)return candidates.find(value=>/^CN\d{8,13}[A-Z]\d?$/i.test(value)) || candidates[0];
  const application=sample.match(/(?:申请号|申请号码|application\s*(?:no\.?|number))[：: \t]*([0-9]{8,13}(?:\.[0-9X])?)/i);
  return application?.[1] || '';
}

function cleanFilename(name) {
  return basename(String(name || '未命名专利'),extname(String(name || ''))).replace(/[_-]+/g,' ').trim().slice(0,160);
}

function detectTitle(text,name,patentNumber) {
  const sample=String(text || '').replace(/\r\n?/g,'\n').slice(0,16000);
  const marked=sample.match(/(?:\(\s*54\s*\)|\[\s*54\s*\])?[ \t]*(?:发[ \t]*明|实[ \t]*用[ \t]*新[ \t]*型)?[ \t]*名[ \t]*称[ \t]*[：:]?[ \t]*(?:\n[ \t]*)?([^\n]{2,160})/u);
  if(marked){const title=marked[1].replace(/[ \t]+/g,' ').trim().replace(/[。；;]+$/u,'');if(title && !/^(?:权利要求书|说明书|摘要)$/u.test(title))return title.slice(0,160);}
  let fallback=cleanFilename(name);
  if(patentNumber && patentKey(fallback)===patentKey(patentNumber))fallback=`专利 ${patentNumber}`;
  return fallback || (patentNumber?`专利 ${patentNumber}`:'未命名专利');
}

function sectionEnd(text,start) {
  const tail=text.slice(start), match=tail.match(/(?:^|\n)[ \t]*(?:说[ \t]*明[ \t]*书(?:[ \t]*(?:摘[ \t]*要|附[ \t]*图))?|摘[ \t]*要|附[ \t]*图[ \t]*说[ \t]*明|claims|patentanspr[üu]che|revendications|description)[ \t]*(?:\n|$)/imu);
  return match?start+match.index:text.length;
}

const PAGE_ARTIFACT=/^(?:\[?\s*第?\s*\d+\s*页(?:\s*(?:[/／]|共)\s*\d+\s*页?)?\s*\]?|\d+\s*[/／]\s*\d+|权\s*利\s*要\s*求\s*书\s*\d+\s*[/／]\s*\d+\s*页?)$/iu;

// Pasted claim text is the preferred ingestion path. Keep every substantive
// character intact while removing only deterministic copy/PDF artefacts that
// have no legal meaning. The unmodified input can be retained by the caller.
export function prepareClaimText(value) {
  const original=String(value || '').replace(/\r\n?/g,'\n').trim();
  let removedLines=0,removedCharacters=0;
  const withoutInvisible=original.replace(/[\u200B-\u200D\u2060\uFEFF]/gu,()=>{removedCharacters++;return '';}).replace(/\u00A0/gu,' ').replace(/\f/gu,'\n');
  const lines=[];
  for(const rawLine of withoutInvisible.split('\n')){
    const line=rawLine.replace(/[ \t]+$/gu,''),compact=line.replace(/\s+/gu,'');
    if(/^(?:权利要求书|CLAIMS)$/iu.test(compact) || PAGE_ARTIFACT.test(line.trim())){removedLines++;continue;}
    lines.push(line);
  }
  const text=lines.join('\n').replace(/\n{3,}/gu,'\n\n').trim(),badCharacterCount=(text.match(/\uFFFD/gu) || []).length;
  const hasNumberedClaims=/^[ \t]*1[.、．)）](?!\d)/mu.test(text);
  let candidates=[];
  try{candidates=hasNumberedClaims?claimSetCandidates(text):[];}catch{/* Diagnostics are returned to the caller. */}
  const count=candidates.length?Math.max(...candidates.map(candidate=>candidate.count)):0,warnings=[];
  if(badCharacterCount)warnings.push(`发现 ${badCharacterCount} 个无法识别的乱码字符`);
  if(!hasNumberedClaims)warnings.push('没有找到以“1.”或“1、”开头的第一项权利要求');
  if(candidates.length>1)warnings.push(`识别到 ${candidates.length} 套权利要求，导入后需要选择其中一套`);
  if(text && !/[。.;；]$/u.test(text))warnings.push('最后一项没有常见结束标点，请检查是否复制完整');
  return {text,original,changed:text!==original,removedLines,removedCharacters,badCharacterCount,hasNumberedClaims,count,claimSetCount:candidates.length,warnings};
}

export function extractClaims(text) {
  const normalized=String(text || '').replace(/\r\n?/g,'\n');
  const header=normalized.match(/(?:^|\n)[ \t]*(?:权[ \t]*利[ \t]*要[ \t]*求[ \t]*书|claims|patentanspr[üu]che|revendications)[ \t]*(?:\n|$)/imu);
  let start;
  if(header)start=header.index+header[0].length;
  else {
    const first=normalized.match(/(?:^|\n)[ \t]*1[.、．)](?!\d)[ \t]*/mu);
    if(!first)return {text:'',count:0};
    start=first.index+(first[0].startsWith('\n')?1:0);
  }
  const value=prepareClaimText(normalized.slice(start,sectionEnd(normalized,start))).text;
  let count=0;try{count=splitPatentClaims(value).length;}catch{count=[...value.matchAll(/^[ \t]*\d{1,3}[.、．)](?!\d)/gmu)].length;}
  return {text:value,count};
}

export function jurisdictionFor(patentNumber) {
  const prefix=String(patentNumber).toUpperCase().match(/^[A-Z]{2}/)?.[0];
  return {CN:'中国',US:'美国',EP:'欧洲',WO:'PCT',JP:'日本',KR:'韩国'}[prefix] || '中国';
}

export function inspectPatentSpreadsheetRow(input,existing={patentNumbers:new Set(),fileHashes:new Set()}){
  const patentNumber=String(input.patentNumber || '').trim().slice(0,100),prepared=prepareClaimText(input.claimText),claimText=prepared.text;
  const title=String(input.title || '').trim().slice(0,160) || (patentNumber?`专利 ${patentNumber}`:`${input.sheetName || 'Excel'} 第 ${input.rowNumber || '?'} 行`);
  const numberDuplicate=patentNumber && existing.patentNumbers.has(patentKey(patentNumber)),fileDuplicate=Boolean(input.fileDuplicate || existing.fileHashes.has(input.file?.sha256));
  const messages=[`${input.sheetName || '工作表'}第 ${input.rowNumber || '?'} 行`];let status='ready';
  if(fileDuplicate || numberDuplicate){status='duplicate';messages.push(fileDuplicate?'该 Excel 已在资产库中':'专利号已在资产库中');}
  if(!patentNumber && status!=='duplicate'){status='warning';messages.push('未填写专利号，请导入前确认');}
  if(!claimText){status='error';messages.push('缺少权利要求原文');}
  if(prepared.badCharacterCount){status='error';messages.push(`发现 ${prepared.badCharacterCount} 个乱码字符，请重新复制权利要求`);}
  if(claimText && !prepared.hasNumberedClaims){status='error';messages.push('没有找到从第 1 项开始的权利要求');}
  if(claimText.length>60000){status='error';messages.push('权利要求超过 60,000 字符，请拆分或清理文本');}
  const claimSetCount=claimText?claimSetCandidates(claimText).length:0;
  if(claimSetCount>1 && !['duplicate','error'].includes(status)){status='warning';messages.push(`识别到 ${claimSetCount} 套内容，导入后请选择要拆解的一套`);}
  const rawType=String(input.patentType || ''),patentType=/实用|utility/i.test(rawType)?'utility':'invention';
  const claimCount=[...claimText.matchAll(/^\s*\d+[.、．)]/gmu)].length;
  if(prepared.removedLines && !['duplicate','error'].includes(status))messages.push(`已自动移除 ${prepared.removedLines} 行页码或章节标题`);
  return {fileId:input.file?.id || input.fileId,name:`${input.file?.name || input.name || '专利资产.xlsx'} · ${input.sheetName || '工作表'}!${input.rowNumber || '?'}`,title,patentNumber,
    jurisdiction:String(input.jurisdiction || '').trim().slice(0,100) || jurisdictionFor(patentNumber),patentType,technicalFocus:String(input.technicalFocus || '').trim().slice(0,150),claimText,claimCount,claimSetCount,status,messages,
    claimImportStats:{rawCharacters:prepared.original.length,storedCharacters:claimText.length,removedLines:prepared.removedLines,removedCharacters:prepared.removedCharacters},sheetName:String(input.sheetName || '').slice(0,100),rowNumber:Number(input.rowNumber) || null};
}

// Patsnap/other authorized database exports are used to refresh an asset that
// already exists in the portfolio. A partial export (only the first or only
// independent claims) is deliberately never treated as a complete claim set.
export function inspectClaimUpdateRow(input,project=null){
  const patentNumber=String(input.patentNumber || '').trim().slice(0,100),claimText=String(input.claimText || '').trim(),messages=[];
  let status='ready',prepared=null;
  if(!patentNumber){status='error';messages.push('缺少公开（公告）号，无法匹配现有专利');}
  else if(!project){status='unmatched';messages.push(`资产库中没有专利号 ${patentNumber}，请先导入该专利资产`);}
  else if(project.isDemo){status='error';messages.push('演示专利不能更新，请选择公司专利资产');}
  if(!claimText){
    status='error';
    if(input.firstClaim || input.independentClaims)messages.push('当前文件只有“第一权利要求”或“独立权利要求”，不能用于完整拆解；请在智慧芽导出字段中选择“权利要求”');
    else messages.push('缺少完整“权利要求”字段');
  } else {
    prepared=prepareClaimText(claimText);
    if(prepared.badCharacterCount){status='error';messages.push(`发现 ${prepared.badCharacterCount} 个乱码字符，请重新导出权利要求`);}
    if(!prepared.hasNumberedClaims || !prepared.count){status='error';messages.push('没有找到从第 1 项开始的完整权利要求');}
    if(prepared.text.length>60000){status='error';messages.push('权利要求超过 60,000 字符，请检查是否混入说明书或重复文本');}
    if(prepared.claimSetCount>1 && status==='ready'){status='warning';messages.push(`识别到 ${prepared.claimSetCount} 套权利要求，更新后需要人工选择要拆解的一套`);}
    if(project && normalize(prepared.text)===normalize(project.claimText)){status='unchanged';messages.push('与资产库现有权利要求一致，无需重复更新');}
    if(prepared.removedLines && !['error','unchanged'].includes(status))messages.push(`将自动移除 ${prepared.removedLines} 行页码或章节标题`);
  }
  return {fileId:input.file?.id || input.fileId || null,name:`${input.file?.name || input.name || '权利要求.xlsx'} · ${input.sheetName || '工作表'}!${input.rowNumber || '?'}`,
    title:String(input.title || project?.title || '').trim().slice(0,160),patentNumber,projectId:project?.id || null,projectTitle:project?.title || '',projectUpdatedAt:project?.updatedAt || null,
    claimText:prepared?.text || claimText,claimCount:prepared?.count || 0,claimSetCount:prepared?.claimSetCount || 0,status,messages,sourceUrl:String(input.sourceUrl || '').trim().slice(0,2000),
    claimImportStats:{rawCharacters:prepared?.original.length || claimText.length,storedCharacters:prepared?.text.length || claimText.length,removedLines:prepared?.removedLines || 0,removedCharacters:prepared?.removedCharacters || 0},
    sheetName:String(input.sheetName || '').slice(0,100),rowNumber:Number(input.rowNumber) || null};
}

export function inspectPatentDocument(input,existing={patentNumbers:new Set(),fileHashes:new Set()}) {
  const patentNumber=detectPatentNumber(input.text,input.file?.name || input.name || '');
  const claims=extractClaims(input.text),prepared=prepareClaimText(claims.text),messages=[];
  const patentType=/实[ \t]*用[ \t]*新[ \t]*型|utility\s+model/i.test(input.text) || /U\d?$/i.test(patentNumber)?'utility':'invention';
  const numberDuplicate=patentNumber && existing.patentNumbers.has(patentKey(patentNumber));
  const fileDuplicate=input.file?.sha256 && existing.fileHashes.has(input.file.sha256);
  let status='ready';
  if(fileDuplicate || numberDuplicate){status='duplicate';messages.push(fileDuplicate?'相同文件已在资产库中':'专利号已在资产库中');}
  if(!patentNumber){status=status==='duplicate'?status:'warning';messages.push('未识别到专利号，可在预览中补充');}
  if(!claims.text || claims.text.length<15){status='error';messages.push('未识别到权利要求书；扫描件请先 OCR');}
  if(prepared.badCharacterCount){status='error';messages.push(`权利要求中发现 ${prepared.badCharacterCount} 个乱码字符，请改为从专利数据库复制`);}
  if(claims.text.length>60000){status='error';messages.push('权利要求超过 60,000 字符，请拆分或清理文本');}
  const claimSetCount=claims.text?claimSetCandidates(claims.text).length:0;
  if(claimSetCount>1 && !['duplicate','error'].includes(status)){status='warning';messages.push(`识别到 ${claimSetCount} 套内容，导入后请选择要拆解的一套`);}
  return {fileId:input.file?.id || input.fileId,name:input.file?.name || input.name,title:detectTitle(input.text,input.file?.name || input.name,patentNumber),patentNumber,
    jurisdiction:jurisdictionFor(patentNumber),patentType,claimText:claims.text,claimCount:claims.count,claimSetCount,status,messages,
    claimImportStats:{rawCharacters:String(input.text || '').length,storedCharacters:claims.text.length,removedLines:prepared.removedLines,removedCharacters:prepared.removedCharacters}};
}
