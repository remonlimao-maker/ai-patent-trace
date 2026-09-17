import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsManager } from '../lib/settings.mjs';

const temporary=t=>{
  const directory=mkdtempSync(join(tmpdir(),'patent-settings-test-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return directory;
};

test('provider presets configure compatible endpoints and keep keys separate',t=>{
  const directory=temporary(t), settings=settingsManager(directory);
  assert.equal(settings.publicView().provider,'openai');

  let view=settings.save({provider:'deepseek',apiKey:'deepseek-secret'});
  assert.equal(view.baseUrl,'https://api.deepseek.com');
  assert.equal(view.apiStyle,'chat');
  assert.equal(view.model,'deepseek-flash');
  assert.equal(view.hasApiKey,true);

  view=settings.save({provider:'deepseek',apiStyle:'responses'});
  assert.equal(view.apiStyle,'chat');

  view=settings.save({provider:'zhipu_glm',apiKey:'glm-secret'});
  assert.equal(view.providerLabel,'智谱 GLM');
  assert.equal(view.baseUrl,'https://open.bigmodel.cn/api/paas/v4');
  assert.equal(view.apiStyle,'chat');
  assert.equal(view.model,'glm-5.3');
  assert.equal(view.hasApiKey,true);

  view=settings.save({provider:'kimi_cn'});
  assert.equal(view.baseUrl,'https://api.moonshot.cn/v1');
  assert.equal(view.model,'kimi-k2.6');
  assert.equal(view.hasApiKey,false);

  settings.save({provider:'kimi_cn',apiKey:'kimi-secret'});
  view=settings.save({provider:'deepseek'});
  assert.equal(view.hasApiKey,true);
  assert.equal(settings.get().apiKey,'deepseek-secret');
  assert.equal(view.dualAgent.ready,true);assert.equal(view.dualAgent.submitter.provider,'deepseek');assert.equal(view.dualAgent.reviewer.provider,'deepseek');

  view=settings.save({provider:'openai',model:'gpt-review-test',apiKey:'openai-secret',reviewerProvider:'openai'});
  assert.equal(view.dualAgent.ready,true);
  assert.equal(view.dualAgent.submitter.provider,'deepseek');assert.equal(view.dualAgent.submitter.configured,true);
  assert.equal(view.dualAgent.reviewer.provider,'openai');assert.equal(view.dualAgent.reviewer.model,'gpt-review-test');
  assert.equal(settings.get('deepseek').model,'deepseek-flash');assert.equal(settings.get('openai').apiKey,'openai-secret');

  const stored=JSON.parse(readFileSync(join(directory,'settings.json'),'utf8'));
  assert.deepEqual(stored.apiKeys,{deepseek:'deepseek-secret',zhipu_glm:'glm-secret',kimi_cn:'kimi-secret',openai:'openai-secret'});
  assert.equal(stored.profiles.openai.model,'gpt-review-test');
  assert.equal(stored.apiKey,undefined);
});

test('legacy settings infer their provider without exposing keys',t=>{
  const directory=temporary(t);
  writeFileSync(join(directory,'settings.json'),JSON.stringify({baseUrl:'https://api.moonshot.ai/v1',apiStyle:'chat',model:'legacy-kimi',apiKey:'legacy-secret'}));
  const settings=settingsManager(directory), view=settings.publicView();
  assert.equal(view.provider,'kimi_global');
  assert.equal(view.providerLabel,'Kimi（国际）');
  assert.equal(view.hasApiKey,true);
  assert.ok(!JSON.stringify(view).includes('legacy-secret'));
});

test('custom providers require an explicit secure base URL',t=>{
  const settings=settingsManager(temporary(t));
  assert.throws(()=>settings.save({provider:'custom'}),/接口地址无效/);
  assert.throws(()=>settings.save({provider:'custom',baseUrl:'http://models.example/v1'}),/HTTPS/);
  const view=settings.save({provider:'custom',baseUrl:'https://models.example/v1',apiStyle:'chat',model:'company-model'});
  assert.equal(view.provider,'custom');
  assert.equal(view.baseUrl,'https://models.example/v1');
});

test('connection tests are recorded and invalidated when credentials change',t=>{
  const settings=settingsManager(temporary(t));
  settings.save({provider:'deepseek',apiKey:'first-model-key',tavilyKey:'first-search-key'});
  let view=settings.recordTest('model','deepseek');
  view=settings.recordTest('search');
  assert.ok(view.connectionTests.modelVerifiedAt);
  assert.ok(view.connectionTests.searchVerifiedAt);

  view=settings.save({provider:'deepseek',apiKey:'second-model-key'});
  assert.equal(view.connectionTests.modelVerifiedAt,null);
  assert.ok(view.connectionTests.searchVerifiedAt);

  view=settings.save({provider:'deepseek',tavilyKey:'second-search-key'});
  assert.equal(view.connectionTests.searchVerifiedAt,null);
});

test('official providers reject an API key reused across different services',t=>{
  const settings=settingsManager(temporary(t));settings.save({provider:'deepseek',apiKey:'shared-secret'});
  assert.throws(()=>settings.save({provider:'zhipu_glm',apiKey:'shared-secret'}),/同一个 API Key/);
});

test('candidate provider changes remain uncommitted until every connection test succeeds',t=>{
  const directory=temporary(t),settings=settingsManager(directory);
  settings.save({provider:'deepseek',apiKey:'last-known-good',model:'deepseek-flash'});
  const before=readFileSync(join(directory,'settings.json'),'utf8');
  const prepared=settings.prepareBatch([
    {provider:'deepseek',apiKey:'new-deepseek',model:'deepseek-flash',submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'},
    {provider:'zhipu_glm',apiKey:'new-glm',model:'glm-5.3',submitterProvider:'deepseek',reviewerProvider:'zhipu_glm'}
  ]);
  assert.equal(settings.get('deepseek').apiKey,'last-known-good');
  assert.equal(settings.get('zhipu_glm').apiKey,'');
  assert.equal(readFileSync(join(directory,'settings.json'),'utf8'),before);
  const view=settings.commitPrepared(prepared,['deepseek','zhipu_glm']);
  assert.equal(settings.get('deepseek').apiKey,'new-deepseek');
  assert.equal(settings.get('zhipu_glm').apiKey,'new-glm');
  assert.ok(view.providerProfiles.deepseek.verifiedAt);
  assert.ok(view.providerProfiles.zhipu_glm.verifiedAt);
});

test('Patsnap API credentials are verified separately and never exposed',t=>{
  const directory=temporary(t),settings=settingsManager(directory);
  const prepared=settings.preparePatentSource({apiKey:'patsnap-secret'});
  assert.equal(settings.publicView().patentSource.configured,false);
  let view=settings.commitPatentSource(prepared);
  assert.equal(view.patentSource.configured,true);assert.ok(view.patentSource.verifiedAt);assert.ok(!JSON.stringify(view).includes('patsnap-secret'));
  settings.save({provider:'deepseek',apiKey:'model-secret'});
  assert.equal(settings.patentSource().apiKey,'patsnap-secret');
  assert.match(readFileSync(join(directory,'settings.json'),'utf8'),/patsnap-secret/);
});
