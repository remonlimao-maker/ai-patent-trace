import { AppError, now } from './domain.mjs';

const PUBLICATION_STATUSES=Object.freeze(['private','published']);
const text=(value,limit=2000)=>String(value || '').trim().slice(0,limit);
const list=(values,limit=8,itemLimit=500)=>[...new Set((values || []).map(value=>text(value,itemLimit)).filter(Boolean))].slice(0,limit);
const defaultPublication=()=>({status:'private',publishedAt:null,updatedAt:null,payload:null});

export function publicationFor(evidence){
  const publication=evidence?.publication;
  if(!publication || !PUBLICATION_STATUSES.includes(publication.status))return defaultPublication();
  return {...defaultPublication(),...publication};
}

function currentSnapshot(evidence){
  return evidence.snapshots?.find(snapshot=>snapshot.sha256===evidence.currentSnapshotSha256) || evidence.snapshots?.at(-1) || {};
}

function verifiedExcerpts(snapshot,assessment){
  const source=text(snapshot.text,60000),quotes=list(assessment?.quotes,4,700).filter(quote=>source.includes(quote));
  if(quotes.length)return quotes;
  const paragraphs=source.split(/\n\s*\n|(?<=[。！？.!?])\s+/).map(value=>value.trim()).filter(value=>value.length>=30);
  return list(paragraphs.length?paragraphs:[source],2,700);
}

function publicPayload(evidence,publishedAt){
  const snapshot=currentSnapshot(evidence),assessment=evidence.consensus || evidence.assessments?.at(-1) || {},review=evidence.humanReview || {};
  return {
    schemaVersion:1,id:evidence.id,title:text(snapshot.title || evidence.title,500),company:text(snapshot.company || '厂商待核实',200),sourceType:text(snapshot.sourceType || 'other',80),kind:text(snapshot.kind || '',80),
    source:{url:text(snapshot.url,2000),domain:text(snapshot.domain,300),publishedDate:snapshot.publishedDate || null,capturedAt:snapshot.capturedAt || null,sha256:text(snapshot.sha256,128)},
    analysis:{tier:text(assessment.tier || 'unrated',40),reason:text(assessment.reason || '该资料经人工复查后作为公开调查线索发布。',2500),productName:text(assessment.productName,300),model:text(assessment.model,200),version:text(assessment.version,200),quotes:verifiedExcerpts(snapshot,assessment),gaps:list(assessment.gaps,8,500)},
    candidates:(evidence.candidates || []).slice(0,8).map(candidate=>({patentNumber:text(candidate.patentNumber,160),title:text(candidate.title,500),score:Number(candidate.score) || 0,matchedFeatures:Number(candidate.matchedFeatures) || 0,totalFeatures:Number(candidate.totalFeatures) || 0,signals:list(candidate.signals,8,200)})),
    review:{status:text(review.status || 'pending',50),conclusion:text(review.conclusion || 'undetermined',80),reviewedAt:review.reviewedAt || null},
    publishedAt,disclaimer:'公开内容是调查线索，不构成专利侵权法律结论。请以原始来源、有效权利要求及专业人员意见为准。'
  };
}

export function setEvidencePublication(evidence,input={}){
  if(typeof input.published!=='boolean')throw new AppError('公开状态必须明确设置');
  const timestamp=now(),previous=publicationFor(evidence);
  evidence.publicationHistory ||= [];
  if(previous.status!== (input.published?'published':'private'))evidence.publicationHistory.push({status:previous.status,changedAt:timestamp,publishedAt:previous.publishedAt || null});
  if(!input.published){evidence.publication={status:'private',publishedAt:null,updatedAt:timestamp,payload:null};return evidence;}
  if(!evidence.humanReview?.reviewedAt || !evidence.humanReview?.reviewer)throw new AppError('必须先保存具名人工复查意见，才能公开发布');
  const publishedAt=previous.status==='published'&&previous.publishedAt?previous.publishedAt:timestamp;
  evidence.publication={status:'published',publishedAt,updatedAt:timestamp,payload:publicPayload(evidence,publishedAt)};
  return evidence;
}

export function publicEvidenceFeed(evidenceCases){
  const items=(evidenceCases || []).map(evidence=>publicationFor(evidence)).filter(publication=>publication.status==='published' && publication.payload).map(publication=>publication.payload)
    .sort((a,b)=>String(b.publishedAt).localeCompare(String(a.publishedAt)));
  return {schemaVersion:1,generatedAt:now(),count:items.length,items};
}
