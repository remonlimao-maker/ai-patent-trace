import { createHash } from 'node:crypto';
import { now, screenEvidence } from './domain.mjs';

export const VECTOR_DIMENSIONS=384;
export const VECTOR_ALGORITHM='hash-ngram-v1';

const STOPWORDS=new Set(['the','and','for','with','from','that','this','into','一种','所述','包括','根据','用于','进行','以及','其中','方法','装置','系统','设备','产品','技术']);

function tokens(value) {
  const text=String(value || '').normalize('NFKC').toLowerCase(), result=[];
  for(const match of text.matchAll(/[a-z0-9][a-z0-9._/+:-]{1,}/g))if(!STOPWORDS.has(match[0]))result.push(match[0]);
  for(const match of text.matchAll(/[\p{Script=Han}]{2,}/gu)){
    const word=match[0];
    if(word.length<=8 && !STOPWORDS.has(word))result.push(word);
    for(let size=2;size<=Math.min(4,word.length);size++)for(let i=0;i<=word.length-size;i++){
      const gram=word.slice(i,i+size);if(!STOPWORDS.has(gram))result.push(gram);
    }
  }
  return result;
}

// A deterministic local embedding keeps the first vector index private and
// immediately usable. The algorithm is versioned so it can later be replaced
// by a multilingual embedding model without changing the factual records.
export function localEmbedding(value) {
  const counts=new Map();for(const token of tokens(value))counts.set(token,(counts.get(token) || 0)+1);
  const vector=new Float32Array(VECTOR_DIMENSIONS);
  for(const [token,count] of counts){
    const hash=createHash('sha256').update(token).digest(), weight=1+Math.log(count);
    for(let offset=0;offset<2;offset++){
      const index=hash.readUInt16BE(offset*2)%VECTOR_DIMENSIONS, sign=hash[4+offset]&1?1:-1;
      vector[index]+=sign*weight;
    }
  }
  let norm=0;for(const value of vector)norm+=value*value;
  if(norm){norm=Math.sqrt(norm);for(let i=0;i<vector.length;i++)vector[i]/=norm;}
  return vector;
}

export function vectorPointId(projectId,featureId) {
  const value=createHash('sha256').update(`${VECTOR_ALGORITHM}:${projectId}:${featureId}`).digest('hex').slice(0,32);
  return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;
}

function claimTextChunks(value) {
  const units=String(value || '').replace(/\r\n?/g,'\n').split(/\n{2,}|(?<=[。！？.!?;；])\s*/u).map(item=>item.replace(/\s+/g,' ').trim()).filter(item=>item.length>=12);
  const chunks=[];let current='';
  for(const unit of units){
    if(current && current.length+unit.length>1100){chunks.push(current);current='';}
    current+=`${current?' ':''}${unit.slice(0,2200)}`;
    if(chunks.length>=59)break;
  }
  if(current)chunks.push(current);
  return chunks.slice(0,60);
}

export function patentVectorPoints(project) {
  if(project.isDemo)return [];
  const features=project.claimsApproved?project.claims.flatMap(claim=>claim.features.map(feature=>({
    id:vectorPointId(project.id,feature.id),projectId:project.id,claimId:claim.id,claimNumber:claim.number,featureId:feature.id,
    patentNumber:project.patentNumber,title:project.title,label:feature.label,excerpt:feature.text.slice(0,500),analysisLevel:'feature',algorithm:VECTOR_ALGORITHM,indexedAt:now(),
    vector:localEmbedding(`${project.title}\n${project.technicalFocus}\n权利要求 ${claim.number}\n${feature.label}\n${feature.text}`)
  }))):[];
  if(features.length)return features;
  const chunks=claimTextChunks(project.claimText);
  return chunks.map((text,index)=>{
    const featureId=`claim-text-${index+1}`,excerpt=text.replace(/^\s*(?:权利要求|claims?)?\s*\d+[.、:]?\s*/iu,'').slice(0,180);
    return {id:vectorPointId(project.id,featureId),projectId:project.id,claimId:null,claimNumber:null,featureId,patentNumber:project.patentNumber,title:project.title,
      label:`专利原文片段 ${index+1}：${excerpt.slice(0,90)}`,excerpt,totalSegments:chunks.length,analysisLevel:'claim_text',algorithm:VECTOR_ALGORITHM,indexedAt:now(),
      vector:localEmbedding(`${project.title}\n${project.technicalFocus}\n${text}`)};
  });
}

export function indexPatent(store,project) {return store.replacePatentVectors(project.id,patentVectorPoints(project));}

export function rebuildPatentVectors(store,projects) {
  let patents=0,points=0;store.clearPatentVectors();
  for(const project of projects){const count=indexPatent(store,project);if(count){patents++;points+=count;}}
  return {...store.vectorStatus(),patents,points,reindexedAt:now()};
}

function documentChunks(document) {
  const identity=[document.title,document.company,document.productName,document.model,document.version].filter(Boolean).join(' · ');
  const paragraphs=String(document.text || '').split(/\n{2,}|(?<=[。！？.!?;；])\s*/u).map(x=>x.trim()).filter(Boolean);
  const chunks=[];let current='';
  for(const paragraph of paragraphs){
    if(current && current.length+paragraph.length>1200){chunks.push(`${identity}\n${current}`);current='';}
    current+=`${current?'\n':''}${paragraph.slice(0,2400)}`;
    if(chunks.length>=39)break;
  }
  if(current || !chunks.length)chunks.push(`${identity}\n${current || document.text || ''}`);
  return chunks;
}

export function vectorScreenEvidence(store,document,projects) {
  const projectMap=new Map(projects.filter(project=>!project.isDemo).map(project=>[project.id,project])), matches=new Map();
  for(const chunk of documentChunks(document)){
    for(const result of store.searchPatentVectors(localEmbedding(chunk),24)){
      const similarity=Math.max(-1,Math.min(1,1-(result.distance*result.distance/2)));
      if(similarity<0.05 || !projectMap.has(result.projectId))continue;
      const row=matches.get(result.projectId) || {projectId:result.projectId,features:new Map(),best:0};
      const previous=row.features.get(result.featureId);
      row.best=Math.max(row.best,similarity);if(!previous || similarity>previous.similarity)row.features.set(result.featureId,{similarity,result});matches.set(result.projectId,row);
    }
  }
  return [...matches.values()].map(match=>{
    const project=projectMap.get(match.projectId), features=project.claims.flatMap(claim=>claim.features), ranked=[...match.features.entries()].sort((a,b)=>b[1].similarity-a[1].similarity),analysisLevel=ranked.some(([,value])=>value.result.analysisLevel==='feature')?'feature':'claim_text';
    const mean=ranked.slice(0,5).reduce((n,row)=>n+row[1].similarity,0)/Math.min(ranked.length,5),totalFeatures=features.length || Math.max(...ranked.map(([,value])=>Number(value.result.totalSegments) || 0),ranked.length);
    return {projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:Math.min(99,Math.round((match.best*.65+mean*.35)*100)),
      vectorScore:Math.round(match.best*100),matchedFeatures:ranked.length,totalFeatures,matchedFeatureIds:ranked.map(row=>row[0]),analysisLevel,
      signals:ranked.slice(0,4).map(([id,value])=>features.find(feature=>feature.id===id)?.label || value.result.label).filter(Boolean),status:'candidate',screenedAt:now(),method:'vector'};
  }).sort((a,b)=>b.score-a.score || b.matchedFeatures-a.matchedFeatures).slice(0,12);
}

export function mergeScreening(document,lexical,vector) {
  const merged=new Map();
  for(const row of [...lexical,...vector]){
    const current=merged.get(row.projectId);
    if(!current){merged.set(row.projectId,{...row,analysisLevel:row.analysisLevel || 'feature',method:row.method || 'keyword'});continue;}
    current.score=Math.max(current.score,row.score);current.vectorScore=Math.max(current.vectorScore || 0,row.vectorScore || 0);
    current.matchedFeatureIds=[...new Set([...(current.matchedFeatureIds || []),...(row.matchedFeatureIds || [])])];
    current.matchedFeatures=current.matchedFeatureIds.length;current.signals=[...new Set([...(current.signals || []),...(row.signals || [])])].slice(0,8);
    current.analysisLevel=current.analysisLevel==='feature' || row.analysisLevel==='feature'?'feature':'claim_text';current.method=current.method===row.method?current.method:'hybrid';
  }
  for(const attachment of document.attachments || [])if(merged.has(attachment.projectId))merged.get(attachment.projectId).status='attached';
  return [...merged.values()].sort((a,b)=>Number(b.status==='attached')-Number(a.status==='attached') || b.score-a.score).slice(0,12);
}

export function hybridScreenEvidence(store,document,projects) {
  return mergeScreening(document,screenEvidence(document,projects),vectorScreenEvidence(store,document,projects));
}
