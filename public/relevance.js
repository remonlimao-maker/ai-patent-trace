// A local retrieval score finds candidates; absence of a patent-specific Agent
// assessment is pending, never an unrelated or low-relevance verdict.
export const RELEVANCE_TIERS=['high','medium','medium_screening','medium_disputed','pending','low','unrelated'];
export function relevanceTier(triage){
  if(!triage || triage.provider==='local' || triage.reason==='本轮初筛没有在检索到的正文片段中找到可支持该专利的具体技术引文。')return 'pending';
  if(triage.provider==='dual_agent' && triage.submitterTier==='medium' && triage.decision!=='approve' && ['low','unrelated'].includes(triage.tier))return 'medium_disputed';
  if(triage.tier==='medium' && triage.provider!=='dual_agent')return 'medium_screening';
  return ['high','medium','low','unrelated'].includes(triage.tier)?triage.tier:'pending';
}

export function relevanceScore({triage,candidate={},evidenceQuality={},suspicious=false}={}){
  const tier=relevanceTier(triage),local=Math.max(0,Math.min(100,Number(candidate.score) || 0)),relations=Math.min(3,Number(candidate.relationGroupCoverage) || (candidate.matchedRelationGroups || []).length),hasIndependent=(candidate.matchedIndependentClaimNumbers || []).length>0,hasDependent=(candidate.matchedDependentClaimNumbers || []).length>0,quality=Math.max(0,Math.min(100,Number(evidenceQuality.score) || 0)),sourcePoints={P0:6,P1:5,P2:3,P3:2,P4:0}[evidenceQuality.sourcePriority || 'P4'] || 0,dualApproved=Boolean(suspicious && triage?.provider==='dual_agent'),identity=Boolean(triage?.model || triage?.productName),quote=Boolean(triage?.quotes?.some(value=>String(value).trim().length>=12));
  if(tier==='unrelated')return 0;
  const raw=Math.round(({high:34,medium:24,medium_screening:20,medium_disputed:16,low:10}[tier] || 10)+local*.3+relations*4+(hasIndependent?4:0)+(hasDependent?5:0)+(hasIndependent&&hasDependent?3:0)+quality*.08+sourcePoints+(dualApproved?8:0)+(identity?3:0)+(quote?2:0));
  // Keep the displayed score inside its Agent-assessed group. Source quality
  // and a broad local match must never turn an unrelated result into "high".
  if(tier==='high')return Math.max(80,Math.min(100,raw));
  if(tier==='medium')return Math.max(70,Math.min(79,raw));
  if(tier==='medium_screening')return Math.max(60,Math.min(69,raw));
  if(tier==='medium_disputed')return Math.max(50,Math.min(59,raw));
  return Math.min(49,raw);
}
