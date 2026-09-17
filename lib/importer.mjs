import { writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { id, now, digest, AppError } from './domain.mjs';

const execute=promisify(execFile);
const HEADER_ALIASES={
  title:['专利名称','专利标题','标题','发明名称','实用新型名称','资产名称','title','patenttitle'],
  patentNumber:['专利号','专利编号','公开号','公告号','公开公告号','公开（公告）号','授权公告号','申请号','patentnumber','publicationnumber','applicationnumber'],
  jurisdiction:['权利覆盖市场','覆盖市场','司法辖区','国家地区','市场','jurisdiction','market'],
  patentType:['专利类型','类型','patenttype'],
  technicalFocus:['技术方向','技术领域','执行主体','technicalfocus','technology'],
  claimText:['权利要求原文','全部权利要求','权利要求书','权利要求','claims','claimtext'],
  firstClaim:['第一权利要求','首项权利要求','firstclaim'],
  independentClaims:['独立权利要求','independentclaims'],
  sourceUrl:['详情页链接','专利链接','原文链接','来源链接','url','patenturl']
};
const headerKey=value=>String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[\s_\-—–:：/\\()（）]+/gu,'');
const aliasMap=new Map(Object.entries(HEADER_ALIASES).flatMap(([field,aliases])=>aliases.map(alias=>[headerKey(alias),field])));
function cellText(cell){
  const value=cell?.value;if(value===null || value===undefined)return '';
  if(value instanceof Date)return value.toISOString().slice(0,10);
  if(typeof value==='object'){
    if(Array.isArray(value.richText))return value.richText.map(part=>part.text || '').join('');
    if('result' in value && value.result!==undefined)return String(value.result ?? '');
    if('text' in value)return String(value.text || '');
  }
  return String(value);
}
function mappedHeaders(row){
  const columns={};row.eachCell({includeEmpty:false},(cell,column)=>{const field=aliasMap.get(headerKey(cellText(cell)));if(field && !columns[field])columns[field]=column;});return columns;
}
export async function parsePatentWorkbook(bytes){
  const workbook=new ExcelJS.Workbook();
  try{await workbook.xlsx.load(bytes,{ignoreNodes:['dataValidations','drawing','picture','extLst']});}catch{throw new AppError('Excel 解析失败，请使用未加密的 .xlsx 文件');}
  if(workbook.worksheets.length>30)throw new AppError('Excel 工作表超过 30 个，请精简后导入');
  const rows=[],sheetNames=[];let characters=0;
  for(const sheet of workbook.worksheets){
    if(sheet.state==='veryHidden' || !sheet.actualRowCount)continue;
    if(sheet.rowCount>5000)throw new AppError(`工作表“${sheet.name}”行数异常，请清除多余格式后重试`);
    let headerRow=0,columns={};
    for(let rowNumber=1;rowNumber<=Math.min(10,sheet.rowCount);rowNumber++){
      const candidate=mappedHeaders(sheet.getRow(rowNumber));
      if((candidate.claimText || candidate.firstClaim || candidate.independentClaims) && (candidate.title || candidate.patentNumber)){headerRow=rowNumber;columns=candidate;break;}
    }
    if(!headerRow)continue;sheetNames.push(sheet.name);
    for(let rowNumber=headerRow+1;rowNumber<=sheet.rowCount;rowNumber++){
      const row=sheet.getRow(rowNumber),record={};
      for(const [field,column] of Object.entries(columns))record[field]=cellText(row.getCell(column)).replace(/\r\n?/g,'\n').trim();
      if(!Object.values(record).some(Boolean))continue;
      characters+=Object.values(record).reduce((sum,value)=>sum+value.length,0);if(characters>4_000_000)throw new AppError('Excel 可读取文本超过 4,000,000 字符，请拆分工作簿');
      rows.push({...record,sheetName:sheet.name,rowNumber});if(rows.length>200)throw new AppError('每个 Excel 最多导入 200 件专利，请拆分工作簿');
    }
  }
  if(!rows.length)throw new AppError('Excel 中未找到专利数据；表头至少需要“专利名称/专利号”和“权利要求”。智慧芽导出时请选择完整的“权利要求”字段');
  return {rows,sheetNames};
}

export async function extractPDFText(path){
  try {
    if(process.platform==='darwin') {
      const script=fileURLToPath(new URL('../scripts/extract-pdf.swift',import.meta.url));
      const cache=join(process.env.TMPDIR || '/tmp','ai-patent-trace-swift-cache');await mkdir(cache,{recursive:true});
      return (await execute('/usr/bin/swift',['-module-cache-path',cache,script,path],{timeout:90000,maxBuffer:2*1024*1024})).stdout;
    }
    return (await execute('python3',['-c','import sys; from pypdf import PdfReader; r=PdfReader(sys.argv[1]); assert len(r.pages)<=250; print("\\n\\n".join("[第 %s 页]\\n%s" % (i+1,p.extract_text() or "") for i,p in enumerate(r.pages)))',path],{timeout:60000,maxBuffer:2*1024*1024})).stdout;
  } catch {throw new AppError(process.platform==='darwin'?'PDF 解析失败，请使用未加密的文字版 PDF，或直接粘贴权利要求文本':'PDF 解析失败。请安装 Python pypdf，或直接粘贴文本');}
}

export async function importDocument(input, directory, store) {
  if(typeof input.name!=='string' || typeof input.base64!=='string')throw new AppError('文件格式无效');
  const extension=extname(input.name).toLowerCase();
  if(!['.txt','.md','.pdf','.xlsx'].includes(extension))throw new AppError('支持 XLSX、PDF、TXT 和 Markdown 文件');
  if(!/^[A-Za-z0-9+/]*={0,2}$/.test(input.base64))throw new AppError('文件编码无效');
  const bytes=Buffer.from(input.base64,'base64');
  if(!bytes.length || bytes.length>5*1024*1024)throw new AppError('文件大小需在 1 字节到 5 MB 之间');
  const fileId=id(), fileDirectory=join(directory,'files');
  await mkdir(fileDirectory,{recursive:true,mode:0o700});
  const path=join(fileDirectory,fileId+'.blob');
  await writeFile(path,bytes,{mode:0o600});
  try {
    let text;
    if(extension==='.xlsx'){
      if(bytes.subarray(0,2).toString()!=='PK')throw new AppError('文件不是有效 XLSX');
      const spreadsheet=await parsePatentWorkbook(bytes);
      const file={id:fileId,name:input.name.replace(/[/\\\x00-\x1f]/g,'_').slice(0,200),type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',sha256:digest(bytes),createdAt:now(),size:bytes.length};
      store.saveFile(file);return {file,spreadsheet:{rowCount:spreadsheet.rows.length,sheetNames:spreadsheet.sheetNames}};
    } else if(extension==='.pdf') {
      if(bytes.subarray(0,5).toString()!=='%PDF-')throw new AppError('文件不是有效 PDF');
      text=await extractPDFText(path);
      if(text.replace(/\[第 \d+ 页\]/g,'').trim().length<20)throw new AppError('该 PDF 未提取到足够文字，可能是扫描件。请先 OCR 或粘贴文字');
    } else {
      try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new AppError('请将文本文件保存为 UTF-8 编码');}
    }
    if(text.length>120000)throw new AppError('提取文本超过 120,000 字符，请只导入权利要求或相关产品章节');
    const file={id:fileId,name:input.name.replace(/[/\\\x00-\x1f]/g,'_').slice(0,200),type:extension==='.pdf'?'application/pdf':'text/plain',sha256:digest(bytes),createdAt:now(),size:bytes.length};
    store.saveFile(file);
    return {file,text};
  }catch(error){await rm(path,{force:true});throw error;}
}
export const fileBytes=(directory,fileId)=>readFile(join(directory,'files',fileId+'.blob'));
