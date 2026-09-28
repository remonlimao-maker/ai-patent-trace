import { createHash } from 'node:crypto';
import { now, patentTechnicalFeatures, screenEvidence } from './domain.mjs';
import { engineeringConceptTerms } from './technical-terms.mjs';

export const VECTOR_DIMENSIONS=384;
export const VECTOR_ALGORITHM='hash-ngram-v2-engineering';
const PATENT_SCREEN_BATCH_SIZE=200;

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
    for(let start=0;start<unit.length;start+=2200){
      const part=unit.slice(start,start+2200);
      if(current && current.length+part.length>1100){chunks.push(current);current='';}
      current+=`${current?' ':''}${part}`;
    }
  }
  if(current)chunks.push(current);
  return chunks;
}

export function patentVectorPoints(project) {
  if(project.isDemo)return [];
  const features=project.claimsApproved?patentTechnicalFeatures(project).map(feature=>({
    id:vectorPointId(project.id,feature.id),projectId:project.id,claimId:feature.claimId,claimNumber:feature.claimNumber,featureId:feature.id,
    patentNumber:project.patentNumber,title:project.title,label:feature.label,excerpt:feature.text.slice(0,500),analysisLevel:'feature',algorithm:VECTOR_ALGORITHM,indexedAt:now(),
    claimType:feature.claimType,parentNumbers:feature.parentNumbers,dependencyMode:feature.dependencyMode,relationGroup:feature.relationGroup,
    vector:localEmbedding(`${project.title}\n${project.technicalFocus}\n${feature.claimType==='dependent'?'从属':'独立'}权利要求 ${feature.claimNumber}\n${feature.label}\n${feature.text}\n${engineeringConceptTerms(feature.label,feature.text).join(' ')}`)
  })):[];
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

export function ensurePatentIndex(store,project) {
  if(project.isDemo)return 0;
  const status=store.patentVectorIndexStatus(project.id),projectUpdatedAt=Date.parse(project.updatedAt || '') || 0,indexedAt=Date.parse(status.indexedAt || '') || 0;
  // Store timestamps are made monotonic and can be one millisecond ahead when
  // several writes happen in the same clock tick. A tiny tolerance avoids a
  // needless rebuild without masking a substantive project revision.
  if(status.points>0 && status.algorithm===VECTOR_ALGORITHM && indexedAt+10>=projectUpdatedAt)return status.points;
  return indexPatent(store,project);
}

export function rebuildPatentVectors(store,projects) {
  let patents=0,points=0;store.clearPatentVectors();
  for(const project of projects){const count=indexPatent(store,project);if(count){patents++;points+=count;}}
  return {...store.vectorStatus(),patents,points,reindexedAt:now()};
}

export function documentChunks(document) {
  const identity=[document.title,document.company,document.productName,document.model,document.version].filter(Boolean).join(' · ');
  const text=String(document.text || '').replace(/\r\n?/g,'\n'),chunks=[],maxChunks=200,chunkSize=Math.max(1400,Math.ceil(text.length/maxChunks)+180);let start=0;
  while(start<text.length && chunks.length<maxChunks){
    let end=Math.min(text.length,start+chunkSize);
    if(end<text.length){
      const minimum=Math.max(650,Math.floor(chunkSize*.55)),window=text.slice(start+minimum,end),cut=Math.max(window.lastIndexOf('\n'),window.lastIndexOf('。'),window.lastIndexOf('；'),window.lastIndexOf('. '));
      if(cut>0)end=start+minimum+cut+1;
    }
    const excerpt=text.slice(start,end).trim();
    if(excerpt)chunks.push({text:`${identity}\n${excerpt}`,excerpt,charStart:start,charEnd:end,section:`正文字符 ${start+1}–${end}`});
    if(end>=text.length)break;
    start=Math.max(start+1,end-160);
  }
  if(!chunks.length)chunks.push({text:identity,excerpt:'',charStart:0,charEnd:0,section:'正文'});
  return chunks;
}

export function vectorScreenEvidence(store,document,projects) {
  const projectMap=new Map(projects.filter(project=>!project.isDemo).map(project=>[project.id,project])), matches=new Map();
  if(!projectMap.size)return [];
  for(const chunk of documentChunks(document)){
    // Rank every vector from the selected patent scope; vectors belonging to
    // unrelated patents must not consume a global top-k slot and hide a match.
    for(const result of store.searchPatentVectors(localEmbedding(`${chunk.text}\n${engineeringConceptTerms(chunk.text).join(' ')}`),24,[...projectMap.keys()])){
      const similarity=Math.max(-1,Math.min(1,1-(result.distance*result.distance/2)));
      if(similarity<0.05 || !projectMap.has(result.projectId))continue;
      const row=matches.get(result.projectId) || {projectId:result.projectId,features:new Map(),passages:new Map(),best:0};
      const previous=row.features.get(result.featureId);
      row.best=Math.max(row.best,similarity);if(!previous || similarity>previous.similarity)row.features.set(result.featureId,{similarity,result,chunk});
      const passage=row.passages.get(chunk.charStart) || {...chunk,similarity:0,matchedFeatureIds:new Set(),matchedLabels:new Set(),relationGroups:new Set()};
      passage.similarity=Math.max(passage.similarity,similarity);passage.matchedFeatureIds.add(result.featureId);passage.matchedLabels.add(result.label);if(result.relationGroup)passage.relationGroups.add(result.relationGroup);row.passages.set(chunk.charStart,passage);matches.set(result.projectId,row);
    }
  }
  return [...matches.values()].map(match=>{
    const project=projectMap.get(match.projectId), features=patentTechnicalFeatures(project),featureMap=new Map(features.map(feature=>[feature.id,feature])),ranked=[...match.features.entries()].sort((a,b)=>b[1].similarity-a[1].similarity),analysisLevel=ranked.some(([,value])=>value.result.analysisLevel==='feature')?'feature':'claim_text';
    const mean=ranked.slice(0,5).reduce((n,row)=>n+row[1].similarity,0)/Math.min(ranked.length,5),totalFeatures=features.length || Math.max(...ranked.map(([,value])=>Number(value.result.totalSegments) || 0),ranked.length);
    const relationGroups=[...new Set(ranked.map(([id,value])=>featureMap.get(id)?.relationGroup || value.result.relationGroup).filter(Boolean))];
    const independentClaims=[...new Set(ranked.map(([id,value])=>featureMap.get(id)?.claimType==='independent'?(featureMap.get(id)?.claimNumber || value.result.claimNumber):null).filter(Boolean))];
    const dependentClaims=[...new Set(ranked.map(([id,value])=>featureMap.get(id)?.claimType==='dependent'?(featureMap.get(id)?.claimNumber || value.result.claimNumber):null).filter(Boolean))];
    const passages=[...match.passages.values()].sort((a,b)=>b.similarity-a.similarity).slice(0,6).map(passage=>({excerpt:passage.excerpt,charStart:passage.charStart,charEnd:passage.charEnd,section:passage.section,similarity:Math.round(passage.similarity*100),matchedFeatureIds:[...passage.matchedFeatureIds],matchedLabels:[...passage.matchedLabels].filter(Boolean).slice(0,5),relationGroups:[...passage.relationGroups]}));
    const score=Math.min(99,Math.round((match.best*.65+mean*.35)*100)),priority=score>=68 && relationGroups.length>=3?'high':score>=50 && relationGroups.length>=2?'medium':'low';
    return {projectId:project.id,patentNumber:project.patentNumber,title:project.title,score:Math.min(99,Math.round((match.best*.65+mean*.35)*100)),
      vectorScore:Math.round(match.best*100),matchedFeatures:ranked.length,totalFeatures,matchedFeatureIds:ranked.map(row=>row[0]),analysisLevel,
      matchedRelationGroups:relationGroups,relationGroupCoverage:relationGroups.length,matchedIndependentClaimNumbers:independentClaims,matchedDependentClaimNumbers:dependentClaims,passages,priority,
      signals:ranked.slice(0,4).map(([id,value])=>featureMap.get(id)?.label || value.result.label).filter(Boolean),status:'candidate',screenedAt:now(),method:'vector',matchingVersion:'hybrid-passage-v3'};
  }).sort((a,b)=>b.score-a.score || b.matchedFeatures-a.matchedFeatures);
}

export function mergeScreening(document,lexical,vector) {
  const merged=new Map();
  for(const row of [...lexical,...vector]){
    const current=merged.get(row.projectId);
    if(!current){merged.set(row.projectId,{...row,analysisLevel:row.analysisLevel || 'feature',method:row.method || 'keyword'});continue;}
    current.score=Math.max(current.score,row.score);current.vectorScore=Math.max(current.vectorScore || 0,row.vectorScore || 0);
    current.matchedFeatureIds=[...new Set([...(current.matchedFeatureIds || []),...(row.matchedFeatureIds || [])])];
    current.matchedFeatures=current.matchedFeatureIds.length;current.signals=[...new Set([...(current.signals || []),...(row.signals || [])])].slice(0,8);
    current.matchedRelationGroups=[...new Set([...(current.matchedRelationGroups || []),...(row.matchedRelationGroups || [])])];current.relationGroupCoverage=current.matchedRelationGroups.length;
    current.matchedIndependentClaimNumbers=[...new Set([...(current.matchedIndependentClaimNumbers || []),...(row.matchedIndependentClaimNumbers || [])])];
    current.matchedDependentClaimNumbers=[...new Set([...(current.matchedDependentClaimNumbers || []),...(row.matchedDependentClaimNumbers || [])])];
    current.passages=[...(current.passages || []),...(row.passages || [])].sort((a,b)=>(b.similarity || 0)-(a.similarity || 0)).filter((passage,index,all)=>all.findIndex(value=>value.charStart===passage.charStart && value.charEnd===passage.charEnd)===index).slice(0,6);
    current.priority=current.score>=68 && current.relationGroupCoverage>=3?'high':current.score>=50 && current.relationGroupCoverage>=2?'medium':'low';current.matchingVersion='hybrid-passage-v3';
    current.analysisLevel=current.analysisLevel==='feature' || row.analysisLevel==='feature'?'feature':'claim_text';current.method=current.method===row.method?current.method:'hybrid';
  }
  for(const attachment of document.attachments || [])if(merged.has(attachment.projectId))merged.get(attachment.projectId).status='attached';
  return [...merged.values()].sort((a,b)=>Number(b.status==='attached')-Number(a.status==='attached') || b.score-a.score);
}

export function hybridScreenEvidence(store,document,projects) {
  const lexical=[],vector=[];
  for(let offset=0;offset<projects.length;offset+=PATENT_SCREEN_BATCH_SIZE){
    const batch=projects.slice(offset,offset+PATENT_SCREEN_BATCH_SIZE);
    lexical.push(...screenEvidence(document,batch));vector.push(...vectorScreenEvidence(store,document,batch));
  }
  return mergeScreening(document,lexical,vector);
}

export function agentEvidenceContext(item,candidateRows=[],maxChars=10000) {
  const passages=candidateRows.flatMap(row=>(row.passages || []).map(passage=>({...passage,projectId:row.projectId,patentNumber:row.patentNumber}))).sort((a,b)=>(b.similarity || 0)-(a.similarity || 0));
  const selected=[];let used=0;
  for(const passage of passages){
    const excerpt=String(passage.excerpt || '').trim();if(!excerpt || selected.some(row=>row.charStart===passage.charStart && row.charEnd===passage.charEnd))continue;
    const block=`[${passage.section || `正文字符 ${passage.charStart+1}–${passage.charEnd}`}]\n${excerpt}`;
    if(selected.length && used+block.length>maxChars)continue;
    selected.push({...passage,block});used+=block.length+2;if(used>=maxChars)break;
  }
  if(selected.length)return {text:selected.map(row=>row.block).join('\n\n'),strategy:'retrieved_passages',sourceLength:String(item.text || '').length,passages:selected.map(({block,...row})=>row)};
  const text=String(item.text || ''),size=Math.max(500,Math.floor(maxChars/3)),starts=[0,Math.max(0,Math.floor(text.length/2)-Math.floor(size/2)),Math.max(0,text.length-size)],fallback=[];
  for(const start of starts){const excerpt=text.slice(start,start+size).trim();if(excerpt && !fallback.some(row=>row.excerpt===excerpt))fallback.push({excerpt,charStart:start,charEnd:Math.min(text.length,start+size),section:`正文字符 ${start+1}–${Math.min(text.length,start+size)}`});}
  return {text:fallback.map(row=>`[${row.section}]\n${row.excerpt}`).join('\n\n').slice(0,maxChars),strategy:'distributed_fallback',sourceLength:text.length,passages:fallback};
}
