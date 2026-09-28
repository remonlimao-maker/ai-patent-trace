import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { scanReviewRelations, evidenceReviewRelations, reviewWorkbookRows, createReviewWorkbook } from '../lib/review-workbook.mjs';

const projects=[
  {id:'p1',patentNumber:'CN1',title:'一种资源分配方法',reviewOwner:'张工',claims:[]},
  {id:'p2',patentNumber:'CN2',title:'一种调度方法',reviewOwner:'',claims:[]},
  {id:'demo',patentNumber:'DEMO',title:'演示资源分配',isDemo:true,claims:[]}
];
const scan={id:'s1',title:'=不可信资料标题',url:'https://example.com/manual',company:'厂商甲',status:'new',evidenceQuality:{accepted:true,score:80},screening:[
  {projectId:'p1',status:'candidate',score:90},
  {projectId:'p2',status:'candidate',score:70},
  {projectId:'demo',status:'candidate',score:98}
],patentStates:{p1:{triage:{tier:'high',reason:'命中技术特征'}}},triage:{tier:'medium',patentProjectIds:['p2'],reason:'需继续核实'}};

test('scan export counts patent relations, omits ignored/promoted/demo, and preserves editable ownership columns',async()=>{
  const ignored={...scan,id:'s2',status:'ignored'},promoted={...scan,id:'s3',status:'promoted'},relationIgnored={...scan,id:'s4',patentStates:{p1:{status:'ignored'},p2:{status:'ignored'}}};
  const relations=scanReviewRelations(projects,[scan,ignored,promoted,relationIgnored]);
  assert.equal(relations.length,2);
  const rows=reviewWorkbookRows(relations);assert.equal(rows.themeCount,1);assert.equal(rows.patentCount,2);assert.equal(rows.relationCount,2);
  assert.equal(rows.summary[0][0],'资源分配与调度类');assert.equal(rows.summary[0][1],2);assert.equal(rows.summary[0][2],'p1');assert.equal(rows.summary[0][5],1);assert.equal(rows.summary[0][13],'张工');assert.equal(rows.summary[0][14],'');
  assert.equal(rows.summary[1][2],'p2');assert.equal(rows.summary[1][7],1);
  const {buffer}=await createReviewWorkbook('monitoring',relations,{exportedAt:new Date('2026-09-21T00:00:00Z')});
  const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(buffer);
  assert.deepEqual(workbook.worksheets.map(sheet=>sheet.name),['专利分工','待审线索']);
  assert.equal(workbook.getWorksheet('专利分工').getRow(6).getCell(6).value,1);
  assert.equal(workbook.getWorksheet('待审线索').getRow(6).getCell(8).value,"'=不可信资料标题");
  assert.equal(workbook.getWorksheet('待审线索').getRow(6).getCell(9).value,scan.url);
});

test('monitoring Excel keeps unreviewed matches but excludes unrelated matches',async()=>{
  const pending={...scan,id:'pending',url:'https://example.com/pending',screening:[scan.screening[0]],patentStates:{},triage:null};
  const unrelated={...scan,id:'unrelated',url:'https://example.com/unrelated',screening:[scan.screening[0]],patentStates:{p1:{triage:{tier:'unrelated',provider:'deepseek',reason:'核对后不相关'}}},triage:null};
  const relations=scanReviewRelations(projects,[pending,unrelated]);
  assert.deepEqual(relations.map(relation=>relation.tier),['pending']);
  const rows=reviewWorkbookRows(relations);
  assert.equal(rows.summary[0][9],1);
  assert.equal(rows.summary[0][11],0);
  assert.deepEqual(rows.details.map(row=>row[4]),['待 AI 审查']);
  const workbook=new ExcelJS.Workbook();await workbook.xlsx.load((await createReviewWorkbook('monitoring',relations)).buffer);
  assert.equal(workbook.getWorksheet('专利分工').getRow(6).getCell(10).value,1);
  assert.equal(workbook.getWorksheet('专利分工').getRow(6).getCell(12).value,0);
  assert.equal(workbook.getWorksheet('待审线索').rowCount,6);
});

test('disputed medium remains in monitoring export while low relevance is excluded',()=>{
  const disputed={...scan,id:'disputed',url:'https://example.com/disputed',screening:[scan.screening[0]],patentStates:{p1:{triage:{tier:'low',provider:'dual_agent',decision:'downgrade',submitterTier:'medium',reason:'复核要求补证'}}},triage:null};
  const low={...scan,id:'low',url:'https://example.com/low',screening:[scan.screening[0]],patentStates:{p1:{triage:{tier:'low',provider:'deepseek',reason:'弱相关'}}},triage:null};
  const rows=reviewWorkbookRows(scanReviewRelations(projects,[low,disputed]));
  assert.deepEqual(rows.details.map(row=>row[4]),['复核未通过·中']);
  assert.equal(rows.summary[0][8],1);
  assert.equal(rows.summary[0][10],0);
});

test('evidence export includes unresolved cases and excludes closed cases',()=>{
  const pending={id:'e1',scanItemId:'s1',title:'产品手册',url:'https://example.com/manual',company:'厂商甲',currentSuspicious:true,candidates:[{projectId:'p1',score:90},{projectId:'p2',score:70}],currentTriage:{tier:'high',patentProjectIds:['p1'],reason:'独立权利要求关联'},patentStates:{p1:{triage:{tier:'high'}}},patentReviews:{p1:{humanReview:{status:'pending'}}}};
  const closed={...pending,id:'e2',patentReviews:{p1:{humanReview:{status:'closed'}}}};
  const relations=evidenceReviewRelations(projects,[pending,closed]);assert.equal(relations.length,1);assert.equal(relations[0].patent.id,'p1');assert.equal(relations[0].tier,'high');
  const rows=reviewWorkbookRows(relations);assert.equal(rows.summary.length,1);assert.equal(rows.details[0][15],'e1');
});
