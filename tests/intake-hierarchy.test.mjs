import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIntakeHierarchy, intakeHumanReviewFor } from '../public/intake-hierarchy.js';

const patents=[
  {id:'p1',patentNumber:'CN1',title:'一种节能控制方法',reviewOwner:'甲'},
  {id:'p2',patentNumber:'CN2',title:'一种资源分配方法',reviewOwner:'乙'}
];

test('intake hierarchy prefers the patent explicitly selected during promotion',()=>{
  const documents=[{id:'d1',company:'Ericsson',intakeProjectIds:['p2'],screening:[{projectId:'p1',status:'candidate',score:80},{projectId:'p2',status:'candidate',score:75}]}];
  const themes=buildIntakeHierarchy(documents,patents),groups=themes.flatMap(theme=>theme.patents);
  assert.deepEqual(groups.map(group=>group.projectId),['p2']);
  assert.equal(groups[0].companies[0].name,'Ericsson');
  assert.equal(groups[0].companies[0].items[0].candidate.score,75);
});

test('legacy promoted evidence uses the confirmed AI patent instead of every local candidate',()=>{
  const documents=[{id:'legacy-scan',company:'Nokia',scanReview:{triage:{patentProjectIds:['p2']}},screening:[{projectId:'p1',status:'candidate',score:84},{projectId:'p2',status:'candidate',score:76}]}];
  const groups=buildIntakeHierarchy(documents,patents).flatMap(theme=>theme.patents);
  assert.deepEqual(groups.map(group=>group.projectId),['p2']);
  assert.equal(groups[0].companies[0].items[0].candidate.score,76);
});

test('legacy and manual intake documents keep a truthful fallback hierarchy',()=>{
  const documents=[
    {id:'legacy',company:'Nokia',screening:[{projectId:'p1',status:'candidate'},{projectId:'p2',status:'candidate'}]},
    {id:'manual',company:'Other',screening:[]}
  ];
  const groups=buildIntakeHierarchy(documents,patents).flatMap(theme=>theme.patents);
  assert.deepEqual(new Set(groups.map(group=>group.projectId)),new Set(['p1','p2','unassigned']));
  assert.equal(groups.filter(group=>group.projectId!=='unassigned').reduce((sum,group)=>sum+group.relations,0),2);
});

test('a patent-specific intake card never borrows another patent review',()=>{
  const otherReview={humanReview:{reviewer:'陈召娣',note:'属于另一件专利'}};
  const document={humanReviews:{p1:otherReview}};
  assert.equal(intakeHumanReviewFor(document,'p2'),null);
  assert.equal(intakeHumanReviewFor(document,'p1'),otherReview);
  assert.equal(intakeHumanReviewFor(document,'unassigned'),otherReview);
});

test('an unassigned legacy card does not guess when several patent reviews exist',()=>{
  const document={humanReviews:{p1:{humanReview:{reviewer:'甲'}},p2:{humanReview:{reviewer:'乙'}}}};
  assert.equal(intakeHumanReviewFor(document,'unassigned'),null);
});
