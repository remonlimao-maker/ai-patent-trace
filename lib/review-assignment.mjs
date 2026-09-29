import { relevanceTier } from '../public/relevance.js';
import { patentTheme, PATENT_THEMES } from '../public/theme.js';
import { historySuccessGroup } from '../public/history-success.js';

const INCLUDED_TIERS=new Set(['high','medium','medium_screening','medium_disputed']);
const tierPriority={high:4,medium:3,medium_screening:2,medium_disputed:1};
const pairKey=(sourceId,projectId)=>`${sourceId}::${projectId}`;
const selectedCaseCandidates=evidence=>{
  if(evidence.evidenceQuality?.accepted===false)return [];
  const candidates=evidence.candidates || [],promoted=new Set(evidence.promotedProjectIds || []),ids=[...new Set([...(evidence.currentTriage?.patentProjectIds || []),...Object.keys(evidence.patentReviews || {})])];
  return ids.length?ids.filter(projectId=>!promoted.has(projectId)).map(projectId=>candidates.find(candidate=>candidate.projectId===projectId) || {projectId}):candidates.filter(candidate=>!promoted.has(candidate.projectId));
};
const scanTriage=(item,projectId)=>item.patentStates?.[projectId]?.triage || (item.triage?.patentProjectIds?.includes(projectId)?item.triage:null);
const caseTriage=(evidence,projectId,candidateCount)=>evidence.patentStates?.[projectId]?.triage || (evidence.currentSuspicious && (evidence.currentTriage?.patentProjectIds?.includes(projectId) || !evidence.currentTriage?.patentProjectIds?.length && candidateCount===1)?evidence.currentTriage:null);
const addPair=(pairs,sourceId,projectId,tier)=>{
  if(!sourceId || !projectId || !INCLUDED_TIERS.has(tier))return;
  const key=pairKey(sourceId,projectId),existing=pairs.get(key);
  if(!existing || tierPriority[tier]>tierPriority[existing.tier])pairs.set(key,{sourceId,projectId,tier});
};

export function createReviewAssignmentPlan({projects=[],scanItems=[],evidenceCases=[],scope={},createdAt=new Date().toISOString()}={}){
  const assigned=new Map(projects.filter(project=>!project.isDemo && String(project.reviewOwner || '').trim()).map(project=>[project.id,project]));
  const pairs=new Map();
  for(const item of scanItems){
    if(item.evidenceQuality?.accepted===false || ['ignored','promoted'].includes(item.status))continue;
    for(const candidate of (item.screening || []).filter(row=>row.status==='candidate')){
      if(!assigned.has(candidate.projectId) || item.patentStates?.[candidate.projectId]?.status==='ignored' || historySuccessGroup(scope,candidate.projectId,item))continue;
      addPair(pairs,item.id,candidate.projectId,relevanceTier(scanTriage(item,candidate.projectId)));
    }
  }
  for(const evidence of evidenceCases){
    const candidates=selectedCaseCandidates(evidence),historical=new Set(evidence.historySuccessProjectIds || []);
    for(const candidate of candidates){
      if(!assigned.has(candidate.projectId) || historical.has(candidate.projectId) || historySuccessGroup(scope,candidate.projectId,evidence))continue;
      addPair(pairs,evidence.scanItemId || `case:${evidence.id}`,candidate.projectId,relevanceTier(caseTriage(evidence,candidate.projectId,candidates.length)));
    }
  }
  return {version:1,createdAt,pairs:[...pairs.values()].sort((a,b)=>a.projectId.localeCompare(b.projectId) || a.sourceId.localeCompare(b.sourceId))};
}

export function buildReviewAssignmentReport({plan,projects=[],scanItems=[],evidenceCases=[],scope={}}={}){
  const effectivePlan=plan || {version:1,createdAt:null,pairs:[]},projectById=new Map(projects.filter(project=>!project.isDemo).map(project=>[project.id,project])),scanById=new Map(scanItems.map(item=>[item.id,item])),caseBySourceId=new Map(),owners=new Map();
  for(const evidence of evidenceCases){if(evidence.scanItemId)caseBySourceId.set(evidence.scanItemId,evidence);if(evidence.id)caseBySourceId.set(`case:${evidence.id}`,evidence);}
  const rowFor=owner=>{
    const name=String(owner || '').trim() || '待分配';
    if(!owners.has(name))owners.set(name,{reviewOwner:name,patents:new Map(),themeCounts:new Map(),pendingHigh:0,pendingMedium:0,completedHigh:0,completedMedium:0,inProgress:0,missing:0,excludedHistory:0});
    return owners.get(name);
  };
  for(const project of projectById.values()){
    const owner=String(project.reviewOwner || '').trim();if(!owner)continue;
    const row=rowFor(owner),theme=patentTheme(project),patent={projectId:project.id,patentNumber:project.patentNumber || '',title:project.title || '',theme,pendingHigh:0,pendingMedium:0,completedHigh:0,completedMedium:0,excludedHistory:0};
    row.patents.set(project.id,patent);row.themeCounts.set(theme,(row.themeCounts.get(theme) || 0)+1);
  }
  for(const pair of effectivePlan.pairs || []){
    const project=projectById.get(pair.projectId);if(!project)continue;
    const row=rowFor(project.reviewOwner),patent=row.patents.get(project.id);if(!patent){row.missing++;continue;}
    const scan=scanById.get(pair.sourceId),evidence=caseBySourceId.get(pair.sourceId),state=scan?.patentStates?.[pair.projectId],relationReview=evidence?.patentReviews?.[pair.projectId]?.humanReview,closed=relationReview?.status==='closed',ignored=scan?.status==='ignored' || state?.status==='ignored',completed=closed || ignored,high=pair.tier==='high',historical=evidence?.historySuccessProjectIds?.includes(pair.projectId) || historySuccessGroup(scope,pair.projectId,scan || evidence || {});
    if(scan?.evidenceQuality?.accepted===false || evidence?.evidenceQuality?.accepted===false || evidence?.promotedProjectIds?.includes(pair.projectId))continue;
    if(historical){row.excludedHistory++;patent.excludedHistory++;continue;}
    if(relationReview?.status && !['pending','closed'].includes(relationReview.status))row.inProgress++;
    const field=completed?(high?'completedHigh':'completedMedium'):(high?'pendingHigh':'pendingMedium');row[field]++;patent[field]++;
  }
  const themeOrder=theme=>{const index=PATENT_THEMES.indexOf(theme);return index<0?PATENT_THEMES.length:index;};
  const rows=[...owners.values()].map(row=>{
    const themeCounts=[...row.themeCounts].sort((a,b)=>b[1]-a[1] || themeOrder(a[0])-themeOrder(b[0])),patents=[...row.patents.values()].sort((a,b)=>themeOrder(a.theme)-themeOrder(b.theme) || a.patentNumber.localeCompare(b.patentNumber)),patentCount=patents.length,pending=row.pendingHigh+row.pendingMedium,completed=row.completedHigh+row.completedMedium,total=pending+completed,workload=patentCount*50+total*30;
    for(const patent of patents){patent.pending=patent.pendingHigh+patent.pendingMedium;patent.completed=patent.completedHigh+patent.completedMedium;patent.total=patent.pending+patent.completed;patent.workload=50+patent.total*30;}
    return {...row,patents,themeCounts:themeCounts.map(([theme,count])=>({theme,count})),mainDirection:themeCounts.slice(0,2).map(([theme])=>theme).join('；') || '待分类',patentCount,pending,completed,total,workload,completionRate:total?Math.round(completed/total*100):0};
  }).sort((a,b)=>b.workload-a.workload || a.reviewOwner.localeCompare(b.reviewOwner,'zh-CN'));
  const summary=rows.reduce((result,row)=>{result.people++;result.patents+=row.patentCount;result.pendingHigh+=row.pendingHigh;result.pendingMedium+=row.pendingMedium;result.completedHigh+=row.completedHigh;result.completedMedium+=row.completedMedium;result.pending+=row.pending;result.completed+=row.completed;result.total+=row.total;result.workload+=row.workload;result.excludedHistory+=row.excludedHistory || 0;return result;},{people:0,patents:0,pendingHigh:0,pendingMedium:0,completedHigh:0,completedMedium:0,pending:0,completed:0,total:0,workload:0,excludedHistory:0});
  summary.completionRate=summary.total?Math.round(summary.completed/summary.total*100):0;
  return {version:effectivePlan.version || 1,snapshotAt:effectivePlan.createdAt || null,generatedAt:new Date().toISOString(),rows,summary};
}
