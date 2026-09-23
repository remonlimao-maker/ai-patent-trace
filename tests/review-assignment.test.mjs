import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewAssignmentPlan, buildReviewAssignmentReport } from '../lib/review-assignment.mjs';

const projects=[
  {id:'p1',patentNumber:'CN1',title:'节能方法',reviewOwner:'甲',isDemo:false},
  {id:'p2',patentNumber:'CN2',title:'天线装置',reviewOwner:'乙',isDemo:false}
];
const triage=(tier,extra={})=>({tier,provider:'dual_agent',decision:'approve',...extra});

test('review assignment snapshot keeps whole-patent ownership and tracks completion',()=>{
  const scanItems=[
    {id:'s1',status:'new',evidenceQuality:{accepted:true},screening:[{projectId:'p1',status:'candidate'}],patentStates:{p1:{status:'reviewed',triage:triage('high')}}},
    {id:'s2',status:'new',evidenceQuality:{accepted:true},screening:[{projectId:'p2',status:'candidate'}],patentStates:{p2:{status:'reviewed',triage:triage('low',{submitterTier:'medium',decision:'downgrade'})}}},
    {id:'ignored-before',status:'ignored',evidenceQuality:{accepted:true},screening:[{projectId:'p1',status:'candidate'}],patentStates:{p1:{status:'ignored',triage:triage('medium')}}}
  ];
  const evidenceCases=[{id:'e2',scanItemId:'s2',candidates:[{projectId:'p2'}],patentStates:scanItems[1].patentStates,currentSuspicious:false,humanReview:{status:'pending'}}];
  const plan=createReviewAssignmentPlan({projects,scanItems,evidenceCases,createdAt:'2026-09-23T00:00:00.000Z'});
  assert.equal(plan.pairs.length,2);
  let report=buildReviewAssignmentReport({plan,projects,scanItems,evidenceCases});
  assert.equal(report.summary.patents,2);assert.equal(report.summary.pending,2);assert.equal(report.summary.completed,0);assert.equal(report.summary.workload,160);
  scanItems[0].patentStates.p1.status='ignored';evidenceCases[0].humanReview.status='closed';
  report=buildReviewAssignmentReport({plan,projects,scanItems,evidenceCases});
  assert.equal(report.summary.pending,0);assert.equal(report.summary.completed,2);assert.equal(report.rows.find(row=>row.reviewOwner==='甲').completedHigh,1);assert.equal(report.rows.find(row=>row.reviewOwner==='乙').completedMedium,1);
});
