import test from 'node:test';
import assert from 'node:assert/strict';
import { extractClaims, inspectClaimUpdateRow, inspectPatentDocument, inspectPatentSpreadsheetRow, patentKey, prepareClaimText } from '../lib/patent-import.mjs';

const text=`(12)发明专利申请\n(10)申请公布号 CN 118123456 A\n(54)发明名称：无线通信测量方法\n\n权利要求书\n1. 一种无线通信测量方法，包括接收配置信息。\n2. 根据权利要求1所述的方法，还包括发送测量报告。\n\n说明书\n这里是说明书正文。`;

test('batch patent inspection detects metadata and isolates the claims section',()=>{
  const row=inspectPatentDocument({file:{id:'file-1',name:'CN118123456A.pdf',sha256:'hash-1'},text},{patentNumbers:new Set(),fileHashes:new Set()});
  assert.equal(row.patentNumber,'CN118123456A');assert.equal(row.title,'无线通信测量方法');assert.equal(row.claimCount,2);assert.equal(row.status,'ready');
  assert.match(row.claimText,/接收配置信息/);assert.doesNotMatch(row.claimText,/说明书正文/);assert.equal(row.patentType,'invention');assert.equal(row.jurisdiction,'中国');
});

test('European patent imports prefer the English Claims section and stop before translations',()=>{
  const multilingual='1. Description page number.\nClaims\n1. A communication method comprising receiving a configuration.\n2. The method according to claim 1, comprising sending a report.\nPatentansprüche\n1. Kommunikationsverfahren.\n2. Verfahren nach Anspruch 1.\nRevendications\n1. Procédé de communication.';
  const claims=extractClaims(multilingual);assert.equal(claims.count,2);assert.match(claims.text,/A communication method/);assert.doesNotMatch(claims.text,/Kommunikationsverfahren|Procédé/);
});

test('batch inspection flags duplicates and documents without claims',()=>{
  const duplicate=inspectPatentDocument({file:{id:'file-1',name:'patent.pdf',sha256:'hash-1'},text},{patentNumbers:new Set([patentKey('CN-118123456-A')]),fileHashes:new Set()});
  assert.equal(duplicate.status,'duplicate');assert.match(duplicate.messages.join(''),/专利号/);
  const invalid=inspectPatentDocument({file:{id:'file-2',name:'scan.pdf',sha256:'hash-2'},text:'CN119000000A 发明名称：只有摘要，没有权利要求。'},{patentNumbers:new Set(),fileHashes:new Set()});
  assert.equal(invalid.status,'error');assert.match(invalid.messages.join(''),/权利要求/);
});

test('spreadsheet rows keep supplied metadata and flag duplicate patent numbers',()=>{
  const input={file:{id:'excel-1',name:'portfolio.xlsx',sha256:'sheet-hash'},sheetName:'专利资产',rowNumber:2,title:'波束管理方法',patentNumber:'CN118999999B',jurisdiction:'中国',patentType:'发明专利',technicalFocus:'5G NR',claimText:'1. 一种波束管理方法，包括接收参考信号。'};
  const row=inspectPatentSpreadsheetRow(input,{patentNumbers:new Set(),fileHashes:new Set()});assert.equal(row.status,'ready');assert.equal(row.patentType,'invention');assert.equal(row.claimCount,1);assert.equal(row.technicalFocus,'5G NR');
  const duplicate=inspectPatentSpreadsheetRow(input,{patentNumbers:new Set([patentKey(input.patentNumber)]),fileHashes:new Set()});assert.equal(duplicate.status,'duplicate');assert.match(duplicate.messages.join(''),/专利号/);
});

test('pasted claims remove only page artefacts and invisible characters before decomposition',()=>{
  const pasted='权利要求书\n1. 一种无线通信方法，包\u200B括接收配置信息。\n第 1 页 共 2 页\n2. 根据权利要求1所述的方法，还包括发送测量报告。\n2 / 2';
  const prepared=prepareClaimText(pasted);
  assert.equal(prepared.count,2);assert.equal(prepared.claimSetCount,1);assert.equal(prepared.removedLines,3);assert.equal(prepared.removedCharacters,1);
  assert.doesNotMatch(prepared.text,/权利要求书|第 1 页|2 \/ 2|\u200B/);assert.match(prepared.text,/接收配置信息/);
});

test('pasted claims report replacement characters and missing claim numbering',()=>{
  const prepared=prepareClaimText('通信方法包含乱码�，但没有权利要求编号');
  assert.equal(prepared.badCharacterCount,1);assert.equal(prepared.hasNumberedClaims,false);assert.equal(prepared.count,0);assert.equal(prepared.warnings.length,3);
});

test('claim refresh inspection matches an existing asset and rejects partial exports',()=>{
  const project={id:'project-1',title:'控制发射功率',patentNumber:'CN114466440B',claimText:'1. 旧版权利要求。',updatedAt:'2026-09-17T00:00:00.000Z',isDemo:false};
  const ready=inspectClaimUpdateRow({patentNumber:'CN 114466440 B',claimText:'1. 一种控制发射功率的方法。\n2. 根据权利要求1所述的方法，还包括发送报告。',sheetName:'导出结果',rowNumber:2},project);
  assert.equal(ready.projectId,project.id);assert.equal(ready.status,'ready');assert.equal(ready.claimCount,2);
  const partial=inspectClaimUpdateRow({patentNumber:'CN114466440B',firstClaim:'1. 一种控制发射功率的方法。',independentClaims:'1. 一种控制发射功率的方法。'},project);
  assert.equal(partial.status,'error');assert.match(partial.messages.join(''),/不能用于完整拆解/);
  const same=inspectClaimUpdateRow({patentNumber:'CN114466440B',claimText:project.claimText},project);assert.equal(same.status,'unchanged');
});
