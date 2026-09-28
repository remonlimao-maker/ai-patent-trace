import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewWorkflowStage } from '../public/review-workflow.js';

test('human review workflow separates todo, next step, and stopped cases',()=>{
  assert.equal(reviewWorkflowStage({status:'pending',conclusion:'undetermined'}),'todo');
  assert.equal(reviewWorkflowStage({status:'needs_evidence',conclusion:'continue_investigation'}),'todo');
  assert.equal(reviewWorkflowStage({status:'closed',conclusion:'continue_investigation'}),'next');
  assert.equal(reviewWorkflowStage({status:'closed',conclusion:'potential_infringement'}),'next');
  assert.equal(reviewWorkflowStage({status:'closed',conclusion:'infringement_opinion'}),'next');
  assert.equal(reviewWorkflowStage({status:'closed',conclusion:'insufficient_evidence'}),'stopped');
  assert.equal(reviewWorkflowStage({status:'closed',conclusion:'not_supported'}),'stopped');
  assert.equal(reviewWorkflowStage({status:'closed',conclusion:'undetermined'}),'stopped');
});
