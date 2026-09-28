import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchySearchIndex, findHierarchySearchResults } from '../public/hierarchy-search.js';

const themes = [
  { name: '网络节能', patents: [
    { projectId: 'patent-1', patent: { patentNumber: 'CN115866724B', title: '一种数据发送方法', reviewOwner: '张三' }, companies: [{ name: '爱立信' }], items: [{ title: 'Network energy consumption modeling and performance', company: 'Ericsson' }], summary: { high: 2, medium: 1, medium_screening: 3, medium_disputed: 1 } },
    { projectId: 'patent-2', patent: { patentNumber: 'CN123456789A', title: '节能控制装置' }, items: [], summary: { high: 0, medium: 2, medium_screening: 0, medium_disputed: 0 } }
  ] },
  { name: '天线技术', patents: [
    { projectId: 'patent-3', patent: { patentNumber: 'CN987654321B', title: '波束赋形方法' }, items: [{ evidence: { title: 'Antenna performance', company: 'Nokia' } }] }
  ] }
];

test('hierarchy search indexes theme, patent, owner, company, and loaded evidence without opening anything', () => {
  const rows = buildHierarchySearchIndex(themes, {
    'patent-1': { pendingHigh: 4, pendingMedium: 7, reviewOwner: '张三' },
    'patent-2': { pendingHigh: 1, pendingMedium: 2, reviewOwner: '李四' }
  });
  assert.equal(rows.length, 3);
  assert.deepEqual({pendingHigh:rows[0].pendingHigh,pendingMedium:rows[0].pendingMedium,reviewOwner:rows[0].reviewOwner},{pendingHigh:4,pendingMedium:7,reviewOwner:'张三'});
  assert.deepEqual({pendingHigh:rows[2].pendingHigh,pendingMedium:rows[2].pendingMedium,reviewOwner:rows[2].reviewOwner},{pendingHigh:0,pendingMedium:0,reviewOwner:''});
  for (const query of ['CN115866724B', '数据发送', '张三', '爱立信', 'Ericsson', 'energy consumption']) {
    assert.deepEqual(findHierarchySearchResults(rows, query).results.map(row => row.projectId), ['patent-1']);
  }
  assert.equal(findHierarchySearchResults(rows, '网络节能').total, 2);
  assert.deepEqual(findHierarchySearchResults(rows, 'antenna').results.map(row => row.projectId), ['patent-3']);
});

test('hierarchy search trims input, combines terms, and limits results', () => {
  const rows = buildHierarchySearchIndex(themes);
  assert.equal(findHierarchySearchResults(rows, '  网络   cn115866724b ').total, 1);
  assert.equal(findHierarchySearchResults(rows, '   ').total, 0);
  const limited = findHierarchySearchResults(rows, '网络', 1);
  assert.equal(limited.total, 2);
  assert.equal(limited.results.length, 1);
});
