import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { Store } from '../lib/store.mjs';
import { importDocument, fileBytes, parsePatentWorkbook } from '../lib/importer.mjs';

function setup(t){const directory=mkdtempSync(join(tmpdir(),'patent-import-test-'));const store=new Store(directory);t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});return {directory,store};}
test('text imports preserve the exact original bytes and reject invalid inputs',async t=>{
  const {directory,store}=setup(t);const text='1. 用户设备接收 CSI-RS 配置。';
  const result=await importDocument({name:'wireless.txt',base64:Buffer.from(text).toString('base64')},directory,store);
  assert.equal(result.text,text);assert.equal((await fileBytes(directory,result.file.id)).toString(),text);
  await assert.rejects(()=>importDocument({name:'script.exe',base64:'YWJj'},directory,store),/支持/);
  await assert.rejects(()=>importDocument({name:'fake.pdf',base64:'YWJj'},directory,store),/有效 PDF/);
  await assert.rejects(()=>importDocument({name:'bad.txt',base64:'!!!!'},directory,store),/编码/);
});

test('XLSX patent lists preserve multiline claims and identify rows across sheets',async t=>{
  const {directory,store}=setup(t),workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('专利资产');
  sheet.addRow(['专利名称','专利号','权利覆盖市场','专利类型','技术方向','权利要求原文']);
  sheet.addRow(['无线测量方法','CN118000001B','中国','发明专利','5G NR','1. 一种无线通信方法，包括接收 CSI-RS 配置。\n2. 根据权利要求1所述的方法，包括发送 CQI。']);
  const bytes=Buffer.from(await workbook.xlsx.writeBuffer()),result=await importDocument({name:'patents.xlsx',base64:bytes.toString('base64')},directory,store);
  assert.equal(result.spreadsheet.rowCount,1);assert.deepEqual(result.spreadsheet.sheetNames,['专利资产']);assert.match(result.file.type,/spreadsheetml/);
  const parsed=await parsePatentWorkbook(await fileBytes(directory,result.file.id));assert.equal(parsed.rows[0].patentNumber,'CN118000001B');assert.match(parsed.rows[0].claimText,/\n2\./);
});

test('Patsnap export headers map publication number, title, full claims and source link',async()=>{
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('导出结果');
  sheet.addRow(['公开（公告）号','标题','权利要求','第一权利要求','独立权利要求','详情页链接']);
  sheet.addRow(['CN114466440B','控制发射功率的方法及通信设备','1. 一种控制发射功率的方法，包括接收配置信息。\n2. 根据权利要求1所述的方法，还包括发送功率报告。','1. 一种控制发射功率的方法。','1. 一种控制发射功率的方法。','https://analytics.zhihuiya.com/patent/CN114466440B']);
  const parsed=await parsePatentWorkbook(Buffer.from(await workbook.xlsx.writeBuffer())),row=parsed.rows[0];
  assert.equal(row.patentNumber,'CN114466440B');assert.equal(row.title,'控制发射功率的方法及通信设备');assert.match(row.claimText,/\n2\./);assert.match(row.firstClaim,/一种控制发射功率的方法/);assert.equal(row.sourceUrl,'https://analytics.zhihuiya.com/patent/CN114466440B');
});

test('Patsnap partial claim columns remain distinguishable from a full claims export',async()=>{
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('导出结果');sheet.addRow(['公开(公告)号','标题','第一权利要求','独立权利要求']);sheet.addRow(['CN119000002B','部分权利要求导出','1. 一种通信方法。','1. 一种通信方法。']);
  const parsed=await parsePatentWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));assert.equal(parsed.rows.length,1);assert.equal(parsed.rows[0].claimText,undefined);assert.match(parsed.rows[0].firstClaim,/通信方法/);
});

// Tiny, generated text PDF exercises the real native parser; no external fixture download.
function simplePDF(){
  const content='BT /F1 12 Tf 50 760 Td (1. A UE receives CSI-RS configuration and reports CQI on PUSCH.) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  let result='%PDF-1.4\n';const offsets=[0];
  for(const [i,object] of objects.entries()){offsets.push(Buffer.byteLength(result));result+=`${i+1} 0 obj\n${object}\nendobj\n`;}
  const xref=Buffer.byteLength(result);result+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(result);
}
test('native macOS PDF import extracts text and page locations',{skip:process.platform!=='darwin',timeout:100000},async t=>{
  const {directory,store}=setup(t);
  const result=await importDocument({name:'wireless-test.pdf',base64:simplePDF().toString('base64')},directory,store);
  assert.match(result.text,/CSI-RS/);assert.match(result.text,/第 1 页/);assert.equal(result.file.type,'application/pdf');
});
