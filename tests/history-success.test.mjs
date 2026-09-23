import test from 'node:test';
import assert from 'node:assert/strict';
import { companyKeyFor, historySuccessGroup, historySuccessCompanyCount } from '../public/history-success.js';

test('patent-vendor history marker also classifies future matching material',()=>{
  const scope={targetCompanies:[{id:'vendor-1',name:'Example Telecom',aliases:['Example Wireless']}],historySuccessGroups:{'patent-1':{'vendor-1':{companyKey:'vendor-1',companyName:'Example Telecom'}}}};
  const future={targetCompanyId:'vendor-1',company:'Example Telecom',title:'New technical blog'};
  assert.equal(companyKeyFor(future,scope.targetCompanies),'vendor-1');
  assert.equal(historySuccessGroup(scope,'patent-1',future)?.companyName,'Example Telecom');
  assert.equal(historySuccessGroup(scope,'patent-1',{targetCompanyId:null,company:'Example Wireless',title:'New public whitepaper'})?.companyName,'Example Telecom');
  assert.equal(historySuccessGroup(scope,'patent-2',future),null);
  delete scope.historySuccessGroups['patent-1']['vendor-1'];
  assert.equal(historySuccessGroup(scope,'patent-1',future),null);
});

test('name-keyed vendors retain history classification without target-company ID',()=>{
  const scope={targetCompanies:[],historySuccessGroups:{'patent-1':{'name:vendor labs':{companyKey:'name:vendor labs'}}}};
  assert.ok(historySuccessGroup(scope,'patent-1',{company:'Vendor Labs',title:'Future whitepaper'}));
  assert.equal(historySuccessGroup(scope,'patent-1',{company:'Other Labs'}),null);
});

test('history-success vendor counts roll up once per patent-vendor combination',()=>{
  const scope={historySuccessGroups:{first:{ericsson:{},nokia:{}},second:{ericsson:{}}}};
  assert.equal(historySuccessCompanyCount(scope,'first'),2);
  assert.equal(historySuccessCompanyCount(scope,'second'),1);
  assert.equal(historySuccessCompanyCount(scope,'missing'),0);
  assert.equal(['first','second'].reduce((sum,projectId)=>sum+historySuccessCompanyCount(scope,projectId),0),3);
});
