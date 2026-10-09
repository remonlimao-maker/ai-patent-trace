import test from 'node:test';
import assert from 'node:assert/strict';
import { primaryReviewFilters, reviewDestinationRoute } from '../public/review-navigation.js';

test('completed key clues navigate to the dedicated next-step page',()=>{
  assert.equal(reviewDestinationRoute('next'),'review-next');
  assert.equal(reviewDestinationRoute('todo'),'review');
  assert.equal(reviewDestinationRoute('stopped'),'review');
});

test('next-step clues are no longer mixed into evidence-review subfilters',()=>{
  const filters=primaryReviewFilters({todo:3,nextStep:5,stopped:7,history:2,total:17});
  assert.deepEqual(filters.map(([key])=>key),['todo','stopped','history','all']);
  assert.equal(filters.find(([key])=>key==='next'),undefined);
});
