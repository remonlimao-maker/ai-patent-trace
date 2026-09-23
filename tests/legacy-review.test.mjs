import test from 'node:test';
import assert from 'node:assert/strict';
import { affectedAudit, eligibleAffectedPair } from '../scripts/review-legacy-affected.mjs';

const marker='旧版初筛未逐一审查该专利，已恢复为待审查';
const item=(id,overrides={})=>({id,status:'reviewed',evidenceQuality:{accepted:true},screening:[{projectId:id,status:'candidate',analysisLevel:'feature'}],patentStates:{[id]:{status:'new',triage:null,reviewCorrection:marker}},...overrides});

test('legacy repair audit selects only eligible affected patent-document pairs',()=>{
  const eligible=item('eligible');
  const ignored=item('ignored',{status:'ignored'});
  const poor=item('poor',{evidenceQuality:{accepted:false}});
  const alreadyReviewed=item('reviewed',{patentStates:{reviewed:{status:'reviewed',triage:{tier:'low'},reviewCorrection:marker,agentAssessments:[{agentRole:'submitter',tier:'low',patentProjectIds:['reviewed']}]}}});
  const ordinary=item('ordinary',{patentStates:{ordinary:{status:'new',triage:null}}});
  const audit=affectedAudit([eligible,ignored,poor,alreadyReviewed,ordinary]);
  assert.equal(audit.affected,3);
  assert.equal(audit.eligible,1);
  assert.equal(audit.ignored,1);
  assert.equal(audit.qualityRejected,1);
  assert.equal(audit.documents,1);
  assert.equal(eligibleAffectedPair(eligible,eligible.screening[0]),true);
  assert.equal(eligibleAffectedPair(ordinary,ordinary.screening[0]),false);
});
