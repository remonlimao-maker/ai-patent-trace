import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelClient, SearchClient, modelRequestTimeout, obj, str, validateSchema, verifyModelConnection } from '../lib/providers.mjs';

const settings={baseUrl:'https://api.openai.com/v1',apiKey:'test-secret',model:'test-model',apiStyle:'responses'};
test('Responses adapter sends strict JSON schema and does not store responses',async t=>{
  let body,url;let calls=0;
  t.mock.method(globalThis,'fetch',async(u,opts)=>{url=u;body=JSON.parse(opts.body);return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"message":"ok"}'}]}]}));});
  const result=await new ModelClient(settings,undefined,()=>calls++).json('task',{},obj({message:str}));
  assert.equal(result.message,'ok');assert.equal(calls,1);assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(body.store,false);assert.equal(body.max_output_tokens,12000);assert.equal(body.text.format.strict,true);
});
test('compatible adapter uses Chat Completions JSON mode',async t=>{
  let body,url;
  t.mock.method(globalThis,'fetch',async(u,opts)=>{url=u;body=JSON.parse(opts.body);return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"message":"ok"}'}}]}));});
  await new ModelClient({...settings,apiStyle:'chat'}).json('task',{},obj({message:str}));
  assert.equal(url,'https://api.openai.com/v1/chat/completions');assert.equal(body.response_format.type,'json_object');assert.equal(body.messages[0].role,'system');
});
test('GLM 5.3 adapter enables thinking while preserving JSON mode',async t=>{
  let body,url;
  t.mock.method(globalThis,'fetch',async(u,opts)=>{url=u;body=JSON.parse(opts.body);return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"message":"ok"}'}}]}));});
  await new ModelClient({...settings,provider:'zhipu_glm',baseUrl:'https://open.bigmodel.cn/api/paas/v4',model:'glm-5.3',apiStyle:'chat'}).json('task',{},obj({message:str}));
  assert.equal(url,'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  assert.deepEqual(body.thinking,{type:'enabled'});
  assert.equal(body.response_format.type,'json_object');
  assert.equal(modelRequestTimeout({provider:'zhipu_glm'}),300000);
  assert.equal(modelRequestTimeout({provider:'deepseek'}),120000);
});
test('GLM 5.3 reviewer uses its supported bounded low-reasoning mode',async t=>{
  let body;
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{body=JSON.parse(opts.body);return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"message":"ok"}'}}]}));});
  await new ModelClient({...settings,provider:'zhipu_glm',baseUrl:'https://open.bigmodel.cn/api/paas/v4',model:'glm-5.3',apiStyle:'chat'}).json('task',{},obj({message:str}),'review',{thinking:'enabled',reasoningEffort:'low',maxTokens:4096,timeoutMs:120000});
  assert.deepEqual(body.thinking,{type:'enabled'});assert.equal(body.reasoning_effort,'low');assert.equal(body.max_tokens,4096);assert.equal(body.temperature,undefined);
});
test('GLM 5.3 adapter prevents unsupported disabled-thinking requests',async t=>{
  let body;
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{body=JSON.parse(opts.body);return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"message":"ok"}'}}]}));});
  await new ModelClient({...settings,provider:'zhipu_glm',baseUrl:'https://open.bigmodel.cn/api/paas/v4',model:'glm-5.3',apiStyle:'chat'}).json('task',{},obj({message:str}),'review',{thinking:'disabled'});
  assert.deepEqual(body.thinking,{type:'enabled'});assert.equal(body.reasoning_effort,'low');
});
test('model timeout names the slow provider and preserves a resumable instruction',async t=>{
  const timeout=new Error('timed out');timeout.name='TimeoutError';t.mock.method(globalThis,'fetch',async()=>{throw timeout;});
  await assert.rejects(()=>new ModelClient({...settings,provider:'zhipu_glm',model:'glm-5.3',apiStyle:'chat'}).json('task',{},obj({message:str})),/智谱 GLM glm-5\.3 请求超过 300 秒.*补齐双 Agent 审查/);
});
test('GLM connection verification uses the fast official model availability endpoint',async t=>{
  let url,method;t.mock.method(globalThis,'fetch',async(u,options)=>{url=u;method=options.method;return new Response(JSON.stringify({data:[{id:'glm-5.3'},{id:'glm-5.3-flash'}]}));});
  const result=await verifyModelConnection({...settings,provider:'zhipu_glm',baseUrl:'https://open.bigmodel.cn/api/paas/v4',model:'glm-5.3'});
  assert.equal(url,'https://open.bigmodel.cn/api/paas/v4/models');assert.equal(method,undefined);assert.equal(result.mode,'model_availability');
});
test('GLM connection verification rejects a model unavailable to the account',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({data:[{id:'glm-5.3-flash'}]})));
  await assert.rejects(()=>verifyModelConnection({...settings,provider:'zhipu_glm',baseUrl:'https://open.bigmodel.cn/api/paas/v4',model:'glm-5.3'}),/当前不可用模型/);
});
test('truncated or refused output does not become a successful analysis',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({status:'incomplete',output:[]})));
  await assert.rejects(()=>new ModelClient(settings).json('task',{},obj({message:str})),/未完成/);
});
test('provider errors do not echo secrets or upstream response bodies',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('secret-test-value',{status:401}));
  await assert.rejects(()=>new ModelClient(settings).json('task',{},obj({message:str})),e=>e.message.includes('401') && !e.message.includes('secret-test-value'));
});
test('malformed structured responses fail schema validation',()=>{
  assert.throws(()=>validateSchema({foo:'x'},obj({message:str})),/缺少字段/);
  assert.throws(()=>validateSchema({message:42},obj({message:str})),/字符串/);
  assert.throws(()=>validateSchema({message:'ok',extra:'x'},obj({message:str})),/未知字段/);
});
test('Tavily adapter distinguishes snippets from extracted page text',async t=>{
  let body;t.mock.method(globalThis,'fetch',async(_url,options)=>{body=JSON.parse(options.body);return new Response(JSON.stringify({results:[{url:'https://example.com/a',title:'A',content:'snippet'},{url:'https://example.com/b',title:'B',content:'summary',raw_content:'full document',score:.8,published_date:'2026-09-01'}]}));});
  const docs=await new SearchClient('test-key').search('test',{timeRange:'week',maxResults:7,includeDomains:['docs.example'],excludeDomains:['noise.example'],searchDepth:'advanced'});
  assert.equal(docs[0].kind,'search_excerpt');assert.equal(docs[1].kind,'web_extract');assert.equal(docs[1].text,'full document');assert.equal(docs[1].score,.8);assert.equal(docs[1].publishedDate,'2026-09-01');
  assert.equal(body.time_range,'week');assert.equal(body.max_results,7);assert.equal(body.search_depth,'advanced');assert.deepEqual(body.include_domains,['docs.example']);assert.deepEqual(body.exclude_domains,['noise.example']);
});
test('Tavily extract adapter stores full public page text with bounded options',async t=>{
  let body,url,calls=0;t.mock.method(globalThis,'fetch',async(u,options)=>{url=u;body=JSON.parse(options.body);return new Response(JSON.stringify({results:[{url:'https://example.com/manual',raw_content:'full public manual text'}]}));});
  const docs=await new SearchClient('test-key',undefined,()=>calls++).extract(['https://example.com/manual','https://example.com/manual'],{extractDepth:'advanced'});
  assert.equal(url,'https://api.tavily.com/extract');assert.deepEqual(body.urls,['https://example.com/manual']);assert.equal(body.format,'text');assert.equal(body.extract_depth,'advanced');assert.equal(calls,1);assert.deepEqual(docs,[{url:'https://example.com/manual',text:'full public manual text',kind:'web_extract'}]);
});
