import { AppError, digest, id, now, required } from './domain.mjs';
import { archiveEvidenceCase } from './evidence-library.mjs';
import { publicationFor } from './public-evidence.mjs';
import { relevanceTier } from '../public/relevance.js';

export const REVIEW_STATUSES=Object.freeze(['pending','in_review','needs_evidence','escalated','closed']);
export const EXPERT_CONCLUSIONS=Object.freeze(['undetermined','insufficient_evidence','not_supported','continue_investigation','potential_infringement','infringement_opinion']);
export const REVIEWER_ROLES=Object.freeze(['patent_engineer','patent_attorney','lawyer','technical_expert','other']);

const humanReview=()=>({status:'pending',conclusion:'undetermined',reviewer:'',reviewerRole:'other',note:'',reviewedAt:null,humanAuthored:true});
export const emptyHumanReview=humanReview;
const inferredTriage=(triage,assessments=[])=>{
  if(!triage || triage.provider!=='dual_agent' || triage.submitterTier)return triage;
  const submitter=assessments.filter(assessment=>assessment.agentRole==='submitter').at(-1);
  return submitter?{...triage,submitterTier:submitter.tier || ''}:triage;
};
const assessmentFor=assessment=>assessment?{
  tier:assessment.tier,submitterTier:assessment.submitterTier || '',decision:assessment.decision || '',reason:assessment.reason || '',productName:assessment.productName || '',model:assessment.model || '',version:assessment.version || '',
  patentProjectIds:[...(assessment.patentProjectIds || [])],quotes:[...(assessment.quotes || [])],gaps:[...(assessment.gaps || [])],provider:assessment.provider || 'local',
  modelName:assessment.modelName || '',stage:assessment.stage || 'screening',agentRole:assessment.agentRole || 'screening',assessedAt:assessment.assessedAt || now(),runId:assessment.runId || null
}:null;
const assessmentsFor=item=>[
  ...(item.agentAssessments || []),inferredTriage(item.triage,item.agentAssessments || []),
  ...Object.values(item.patentStates || {}).flatMap(state=>[...(state?.agentAssessments || []),inferredTriage(state?.triage,state?.agentAssessments || [])])
].map(assessmentFor).filter(Boolean);
const snapshotFor=item=>({sha256:item.sha256,title:item.title,url:item.url,canonicalUrl:item.canonicalUrl,domain:item.domain,text:item.text,kind:item.kind,fileId:item.fileId || null,fileName:item.fileName || '',sourceType:item.sourceType,
  lane:item.lane,query:item.query || '',targetCompanyId:item.targetCompanyId || null,company:item.company || '',inScope:Boolean(item.inScope),publishedDate:item.publishedDate || null,
  capturedAt:item.capturedAt,firstSeenAt:item.firstSeenAt,lastSeenAt:item.lastSeenAt});
const candidatesFor=item=>(item.screening || []).filter(candidate=>candidate.status==='candidate').map(candidate=>({projectId:candidate.projectId,patentNumber:candidate.patentNumber || '',
  title:candidate.title || '',score:Number(candidate.score) || 0,matchedFeatures:Number(candidate.matchedFeatures) || 0,totalFeatures:Number(candidate.totalFeatures) || 0,
  matchedFeatureIds:[...(candidate.matchedFeatureIds || [])].slice(0,40),signals:[...(candidate.signals || [])].slice(0,8),method:candidate.method || 'local'}));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const needsHumanReview=item=>Object.values(item.patentStates || {}).some(state=>relevanceTier(inferredTriage(state?.triage,state?.agentAssessments || []))==='medium_disputed');

export function syncEvidenceCase(store,item,runId=null){
  let evidence=store.evidenceCaseByScanItem(item.id);
  if(!item.suspicious && !needsHumanReview(item) && !evidence)return null;
  const timestamp=now(),assessments=assessmentsFor(item),snapshot=snapshotFor(item),candidates=candidatesFor(item),consensus=assessmentFor(inferredTriage(item.triage,item.agentAssessments || []));let changed=false;
  if(!evidence){
    evidence={id:id(),scanItemId:item.id,title:item.title,currentSnapshotSha256:item.sha256,currentSuspicious:Boolean(item.suspicious),candidates,assessments:[],snapshots:[],
      humanReview:humanReview(),reviewHistory:[],createdAt:timestamp,updatedAt:timestamp,lastSeenAt:item.lastSeenAt,sourceRunIds:[]};changed=true;
  }
  if(!evidence.snapshots.some(value=>value.sha256===snapshot.sha256)){evidence.snapshots.push(snapshot);changed=true;}
  for(const assessment of assessments){
    const fingerprint=digest(JSON.stringify(assessment));
    if(!evidence.assessments.some(value=>value.fingerprint===fingerprint)){evidence.assessments.push({...assessment,fingerprint});changed=true;}
  }
  if(runId && !evidence.sourceRunIds.includes(runId)){evidence.sourceRunIds.push(runId);changed=true;}
  const current={title:item.title,currentSnapshotSha256:item.sha256,currentSuspicious:Boolean(item.suspicious),candidates,consensus,lastSeenAt:item.lastSeenAt};
  for(const [key,value] of Object.entries(current))if(!same(evidence[key],value)){evidence[key]=value;changed=true;}
  evidence.humanReview ||= humanReview();evidence.reviewHistory ||= [];
  const saved=changed?store.saveEvidenceCase(evidence):evidence;
  archiveEvidenceCase(store,saved);
  return saved;
}

export function recordHumanReview(evidence,input){
  const status=String(input.status || ''),conclusion=String(input.conclusion || ''),reviewerRole=String(input.reviewerRole || '');
  if(!REVIEW_STATUSES.includes(status))throw new AppError('人工复查状态无效');
  if(!EXPERT_CONCLUSIONS.includes(conclusion))throw new AppError('专家意见取值无效');
  if(!REVIEWER_ROLES.includes(reviewerRole))throw new AppError('复查人员角色无效');
  const review={status,conclusion,reviewer:required(input.reviewer,'复查人员',120),reviewerRole,note:required(input.note,'人工复查依据',5000),reviewedAt:now(),humanAuthored:true};
  evidence.reviewHistory ||= [];
  if(evidence.humanReview?.reviewedAt)evidence.reviewHistory.push(evidence.humanReview);
  evidence.humanReview=review;return evidence;
}

export function recordEvidenceRelationReview(existing,evidenceCaseId,projectId,input){
  const record=existing || {schemaVersion:1,evidenceCaseId,projectId,humanReview:humanReview(),reviewHistory:[],createdAt:now(),updatedAt:now()};
  record.evidenceCaseId=evidenceCaseId;record.projectId=projectId;record.reviewHistory ||= [];
  const wrapper={humanReview:record.humanReview || humanReview(),reviewHistory:record.reviewHistory};recordHumanReview(wrapper,input);
  record.humanReview=wrapper.humanReview;record.reviewHistory=wrapper.reviewHistory;return record;
}

export function evidenceCaseSummary(evidence){
  const snapshot=evidence.snapshots.find(value=>value.sha256===evidence.currentSnapshotSha256) || evidence.snapshots.at(-1) || {};
  return {summaryVersion:1,id:evidence.id,scanItemId:evidence.scanItemId,title:evidence.title,url:snapshot.url || '',domain:snapshot.domain || '',sourceType:snapshot.sourceType || '',kind:snapshot.kind || '',fileId:snapshot.fileId || null,fileName:snapshot.fileName || '',targetCompanyId:snapshot.targetCompanyId || null,company:snapshot.company || '',
    currentSnapshotSha256:evidence.currentSnapshotSha256,snapshotCount:evidence.snapshots.length,currentSuspicious:Boolean(evidence.currentSuspicious),currentTriage:evidence.consensus || evidence.assessments.at(-1) || null,
    candidates:evidence.candidates || [],humanReview:evidence.humanReview || humanReview(),reviewCount:(evidence.reviewHistory || []).length+(evidence.humanReview?.reviewedAt?1:0),createdAt:evidence.createdAt,
    updatedAt:evidence.updatedAt,lastSeenAt:evidence.lastSeenAt,textPreview:String(snapshot.text || '').slice(0,500),publication:publicationFor(evidence)};
}
