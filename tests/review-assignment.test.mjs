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
  const evidenceCases=[{id:'e2',scanItemId:'s2',candidates:[{projectId:'p2'}],patentStates:scanItems[1].patentStates,currentSuspicious:false,patentReviews:{p2:{humanReview:{status:'pending'}}}}];
  const plan=createReviewAssignmentPlan({projects,scanItems,evidenceCases,createdAt:'2026-09-23T00:00:00.000Z'});
  assert.equal(plan.pairs.length,2);
  let report=buildReviewAssignmentReport({plan,projects,scanItems,evidenceCases});
  assert.equal(report.summary.patents,2);assert.equal(report.summary.pending,2);assert.equal(report.summary.completed,0);assert.equal(report.summary.workload,160);
  scanItems[0].patentStates.p1.status='ignored';evidenceCases[0].patentReviews.p2.humanReview.status='closed';
  report=buildReviewAssignmentReport({plan,projects,scanItems,evidenceCases});
  assert.equal(report.summary.pending,0);assert.equal(report.summary.completed,2);assert.equal(report.rows.find(row=>row.reviewOwner==='甲').completedHigh,1);assert.equal(report.rows.find(row=>row.reviewOwner==='乙').completedMedium,1);
});

test('case-only assignment relations refresh after human review closes',()=>{
  const project={id:'p1',patentNumber:'CN1',title:'节能方法',reviewOwner:'甲',isDemo:false};
  const plan={version:1,createdAt:'2026-09-28T00:00:00.000Z',pairs:[{sourceId:'case:e1',projectId:'p1',tier:'high'}]};
  const evidenceCases=[{id:'e1',scanItemId:'',patentReviews:{p1:{humanReview:{status:'in_review'}}}}];
  let report=buildReviewAssignmentReport({plan,projects:[project],scanItems:[],evidenceCases});
  assert.equal(report.summary.pending,1);assert.equal(report.summary.completed,0);
  evidenceCases[0].patentReviews.p1.humanReview.status='closed';report=buildReviewAssignmentReport({plan,projects:[project],scanItems:[],evidenceCases});
  assert.equal(report.summary.pending,0);assert.equal(report.summary.completed,1);assert.equal(report.summary.completionRate,100);
});

test('a patent-document relation moved to intake is no longer pending evidence review',()=>{
  const scanItems=[{id:'s1',status:'promoted',evidenceQuality:{accepted:true},screening:[{projectId:'p1',status:'candidate'}],patentStates:{p1:{status:'reviewed',triage:triage('medium')}}}];
  const evidenceCases=[{id:'e1',scanItemId:'s1',candidates:[{projectId:'p1'}],patentStates:scanItems[0].patentStates,currentTriage:triage('medium',{patentProjectIds:['p1']}),promotedProjectIds:['p1'],patentReviews:{}}];
  const plan=createReviewAssignmentPlan({projects:[projects[0]],scanItems,evidenceCases});
  assert.deepEqual(plan.pairs,[]);
  const legacyPlan={version:1,createdAt:'2026-09-28T00:00:00.000Z',pairs:[{sourceId:'s1',projectId:'p1',tier:'medium'}]};
  const report=buildReviewAssignmentReport({plan:legacyPlan,projects:[projects[0]],scanItems,evidenceCases});
  assert.equal(report.summary.pending,0);
});

test('a source excluded by monitoring policy is removed from old assignment snapshots',()=>{
  const scanItems=[{id:'s1',status:'new',evidenceQuality:{accepted:false,reason:'已按配置排除厂商 华为'},screening:[{projectId:'p1',status:'candidate'}],patentStates:{p1:{status:'reviewed',triage:triage('medium')}}}];
  const evidenceCases=[{id:'e1',scanItemId:'s1',evidenceQuality:scanItems[0].evidenceQuality,candidates:[{projectId:'p1'}],patentStates:scanItems[0].patentStates,currentTriage:triage('medium',{patentProjectIds:['p1']}),patentReviews:{}}];
  const legacyPlan={version:1,createdAt:'2026-09-29T00:00:00.000Z',pairs:[{sourceId:'s1',projectId:'p1',tier:'medium'}]};
  assert.deepEqual(createReviewAssignmentPlan({projects:[projects[0]],scanItems,evidenceCases}).pairs,[]);
  assert.equal(buildReviewAssignmentReport({plan:legacyPlan,projects:[projects[0]],scanItems,evidenceCases}).summary.pending,0);
});

test('history-success changes are applied to an existing assignment snapshot in real time',()=>{
  const scanItems=[{id:'s1',status:'new',targetCompanyId:'ericsson',company:'爱立信',evidenceQuality:{accepted:true},screening:[{projectId:'p1',status:'candidate'}],patentStates:{p1:{status:'reviewed',triage:triage('medium')}}}];
  const evidenceCases=[{id:'e1',scanItemId:'s1',targetCompanyId:'ericsson',company:'爱立信',candidates:[{projectId:'p1'}],patentStates:scanItems[0].patentStates,currentTriage:triage('medium',{patentProjectIds:['p1']}),historySuccessProjectIds:['p1'],patentReviews:{}}];
  const plan={version:1,createdAt:'2026-09-23T00:00:00.000Z',pairs:[{sourceId:'s1',projectId:'p1',tier:'medium'}]},scope={targetCompanies:[{id:'ericsson',name:'爱立信',aliases:['Ericsson']}],historySuccessGroups:{p1:{ericsson:{companyKey:'ericsson',companyName:'爱立信'}}}};
  let report=buildReviewAssignmentReport({plan,projects:[projects[0]],scanItems,evidenceCases,scope});
  assert.equal(report.summary.pending,0);assert.equal(report.summary.completed,0);assert.equal(report.summary.excludedHistory,1);assert.equal(report.rows[0].patents[0].excludedHistory,1);
  scope.historySuccessGroups={};evidenceCases[0].historySuccessProjectIds=[];report=buildReviewAssignmentReport({plan,projects:[projects[0]],scanItems,evidenceCases,scope});
  assert.equal(report.summary.pending,1);assert.equal(report.summary.excludedHistory,0);
});
