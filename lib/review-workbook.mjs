import ExcelJS from 'exceljs';
import { RELEVANCE_TIERS, relevanceTier, relevanceScore } from '../public/relevance.js';
import { historySuccessGroup } from '../public/history-success.js';
import { groupPatentThemes } from '../public/theme.js';

const TIERS={high:'高',medium:'复核通过·中',medium_screening:'粗筛·中',medium_disputed:'复核未通过·中',pending:'待 AI 审查',low:'低',unrelated:'不相关'};
const REVIEW_STATUS={pending:'待人工复查',in_review:'复查中',needs_evidence:'待补证',escalated:'专家会签',closed:'已关闭'};
const safeText=value=>{
  const text=String(value ?? '').slice(0,32000);
  return /^[\s\u0000-\u001f]*[=+\-@]/u.test(text)?`'${text}`:text;
};
const realProjects=projects=>new Map(projects.filter(project=>!project.isDemo).map((project,index)=>[project.id,{project,index}]));
const candidateRows=item=>(item.screening || []).filter(candidate=>candidate.status==='candidate');

export function scanReviewRelations(projects,scanItems,scope={}){
  const patents=realProjects(projects),relations=[];
  for(const item of scanItems){
    if(item.evidenceQuality?.accepted===false || ['ignored','promoted'].includes(item.status))continue;
    for(const candidate of candidateRows(item)){
      const found=patents.get(candidate.projectId),state=item.patentStates?.[candidate.projectId];
      if(!found || state?.status==='ignored' || historySuccessGroup(scope,candidate.projectId,item))continue;
      const triage=state?.triage || (item.triage?.patentProjectIds?.includes(candidate.projectId)?item.triage:null);
      const tier=relevanceTier(triage);
      if(tier==='low' || tier==='unrelated')continue;
      relations.push({patent:found.project,index:found.index,candidate,triage,tier,company:item.company || '厂商待核实',title:item.title || '',url:item.url || '',reason:triage?.reason || '',sourceStatus:item.status || 'new',sourceId:item.id || '',caseId:'',capturedAt:item.capturedAt || '',score:relevanceScore({triage,candidate,evidenceQuality:item.evidenceQuality,suspicious:Boolean(state?.suspicious || item.suspicious)})});
    }
  }
  return relations;
}

export function evidenceReviewRelations(projects,cases){
  const patents=realProjects(projects),relations=[];
  for(const evidence of cases){
    const candidates=evidence.candidates || [],ids=[...new Set([...(evidence.currentTriage?.patentProjectIds || []),...Object.keys(evidence.patentReviews || {})])],selected=ids.length?ids.map(projectId=>candidates.find(candidate=>candidate.projectId===projectId) || {projectId,score:0}):candidates;
    for(const candidate of selected.length?selected:[{projectId:'unassigned',score:0}]){
      const relationReview=evidence.patentReviews?.[candidate.projectId]?.humanReview || {status:'pending'};if(relationReview.status==='closed')continue;
      const found=patents.get(candidate.projectId),patent=found?.project || {id:'unassigned',patentNumber:'',title:'未关联现有专利',theme:'其他 / 待分类',reviewOwner:''},state=evidence.patentStates?.[candidate.projectId],triage=state?.triage || (evidence.currentSuspicious && (ids.includes(candidate.projectId) || !ids.length && candidates.length===1)?evidence.currentTriage:null);
      if(evidence.historySuccessProjectIds?.includes(candidate.projectId))continue;
      relations.push({patent,index:found?.index ?? Number.MAX_SAFE_INTEGER,candidate,triage,tier:relevanceTier(triage),company:evidence.company || '厂商待核实',title:evidence.title || '',url:evidence.url || '',reason:triage?.reason || '',sourceStatus:relationReview.status || 'pending',sourceId:evidence.scanItemId || '',caseId:evidence.id || '',capturedAt:evidence.lastSeenAt || '',score:relevanceScore({triage,candidate,suspicious:evidence.currentSuspicious})});
    }
  }
  return relations;
}

export function reviewWorkbookRows(relations){
  const grouped=new Map();
  for(const relation of relations){
    const key=relation.patent.id,group=grouped.get(key) || {projectId:key,patent:relation.patent,index:relation.index,items:[],summary:{relations:0,...Object.fromEntries(RELEVANCE_TIERS.map(tier=>[tier,0]))}};
    group.items.push(relation);group.summary.relations++;group.summary[relation.tier]++;grouped.set(key,group);
  }
  const themes=groupPatentThemes([...grouped.values()]),summary=[],details=[];
  for(const theme of themes){
    const patentCount=theme.patents.filter(group=>group.projectId!=='unassigned').length;
    for(const group of theme.patents){
      const patent=group.patent,counts=group.summary;
      summary.push([theme.name,patentCount,patent.id==='unassigned'?'':patent.id,patent.patentNumber || '',patent.title || '',...RELEVANCE_TIERS.map(tier=>counts[tier]),counts.relations,patent.reviewOwner || '','','']);
      const sorted=[...group.items].sort((a,b)=>RELEVANCE_TIERS.indexOf(a.tier)-RELEVANCE_TIERS.indexOf(b.tier) || b.score-a.score || String(b.capturedAt).localeCompare(String(a.capturedAt)));
      for(const relation of sorted)details.push([theme.name,patent.id==='unassigned'?'':patent.id,patent.patentNumber || '',patent.title || '',TIERS[relation.tier],relation.score,relation.company,relation.title,relation.url,relation.reason,REVIEW_STATUS[relation.sourceStatus] || ({new:'新发现',reviewed:'已阅'})[relation.sourceStatus] || relation.sourceStatus,patent.reviewOwner || '','','',relation.sourceId,relation.caseId]);
    }
  }
  return {summary,details,themeCount:themes.length,patentCount:summary.filter(row=>row[2]).length,relationCount:details.length};
}

const FONT='Microsoft YaHei';
function decorateSheet(sheet,title,note,headers,widths,rows,editableColumns){
  sheet.showGridLines=false;
  sheet.columns=widths.map(width=>({width}));
  sheet.getCell('A2').value=title;sheet.getCell('A2').font={name:FONT,size:15,bold:true,color:{argb:'FF20213D'}};
  sheet.getCell('A3').value=note;sheet.getCell('A3').font={name:FONT,size:10,italic:true,color:{argb:'FF667085'}};
  const header=sheet.getRow(5);header.values=headers;header.height=28;
  header.eachCell(cell=>{cell.font={name:FONT,size:10,bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF252644'}};cell.alignment={vertical:'middle',horizontal:'center'};});
  for(const values of rows){const row=sheet.addRow(values);row.height=25;row.eachCell({includeEmpty:true},(cell,column)=>{cell.font={name:FONT,size:10,color:{argb:'FF20213D'}};cell.alignment={vertical:'middle',horizontal:typeof cell.value==='number'?'right':'left'};if(row.number%2===0)cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF8F9FD'}};if(editableColumns.includes(column)){cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFF0C2'}};}if(typeof cell.value==='string')cell.value=safeText(cell.value);});}
  sheet.views=[{state:'frozen',ySplit:5}];
  sheet.autoFilter={from:{row:5,column:1},to:{row:Math.max(5,sheet.lastRow.number),column:headers.length}};
  sheet.pageSetup={fitToPage:true,fitToWidth:1,fitToHeight:0,orientation:'landscape'};
}

export async function createReviewWorkbook(kind,relations,{exportedAt=new Date()}={}){
  const rows=reviewWorkbookRows(relations),workbook=new ExcelJS.Workbook(),label=kind==='monitoring'?'公开扫描':'证据复查',date=new Date(exportedAt).toISOString().slice(0,10);
  workbook.creator='AI Patent Trace';workbook.created=new Date(exportedAt);workbook.modified=new Date(exportedAt);
  const summary=workbook.addWorksheet('专利分工'),detail=workbook.addWorksheet('待审线索');
  summary.properties.tabColor={argb:'FF252644'};
  decorateSheet(summary,`${label}待审核专利分工`,`${date} 导出 · ${kind==='monitoring'?'公开扫描不含低相关、不相关；':''}中相关按复核通过、仅粗筛、复核未通过分列；复核未通过仍建议人工复查，不等于法律结论。黄色列供线下填写。`,['技术主题','主题专利数','专利ID','专利号','专利名称','高相关','复核通过·中','粗筛·中','复核未通过·中','待 AI 审查','低相关','不相关','关联线索总数','系统责任人','线下分配责任人','分工备注'],[25,15,39,22,42,12,15,13,18,14,12,12,18,18,20,35],rows.summary,[15,16]);
  decorateSheet(detail,`${label}待审线索明细`,`${date} 导出 · ${kind==='monitoring'?'不含低相关、不相关；':''}复核未通过的粗筛中相关单列，仍建议人工复查。黄色列供线下填写。`,['技术主题','专利ID','专利号','专利名称','相关度','综合分','厂商','资料标题','原始链接','AI 粗筛理由','处理状态','系统责任人','线下分配责任人','审核备注','扫描线索ID','证据包ID'],[25,39,22,42,20,12,22,48,58,55,17,18,20,36,39,39],rows.details,[13,14]);
  for(const column of [6,7,8,9,10,11,12,13])summary.getColumn(column).numFmt='#,##0';
  detail.getColumn(6).numFmt='0';
  const buffer=await workbook.xlsx.writeBuffer();
  return {buffer:Buffer.from(buffer),stats:{themeCount:rows.themeCount,patentCount:rows.patentCount,relationCount:rows.relationCount}};
}
