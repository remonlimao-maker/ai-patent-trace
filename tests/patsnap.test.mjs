import test from 'node:test';
import assert from 'node:assert/strict';
import { PatsnapClient, PATSNAP_PATENT_INFO_URL, patsnapText } from '../lib/patsnap.mjs';

test('Patsnap D114 uses Bearer authentication and returns clean full claims',async()=>{
  let url,options;
  const client=new PatsnapClient('patsnap-secret',{fetchImpl:async(input,init)=>{url=input;options=init;return new Response(JSON.stringify({data:{data:[{id:'CN114466440B',title:'发射功率控制方法',cl:'<div class="indep-clm" num="1"><seg-con>1. 一种控制方法，包括接收配置。</seg-con></div><div class="dep-clm" num="2"><seg-con>2. 根据权利要求1所述的方法，包括发送报告。</seg-con></div>'}]}}));}});
  const rows=await client.claims(['CN114466440B']);
  assert.equal(url,PATSNAP_PATENT_INFO_URL);assert.equal(options.method,'POST');assert.equal(options.headers.Authorization,'Bearer patsnap-secret');assert.deepEqual(JSON.parse(options.body),{patent_number:['CN114466440B']});
  assert.equal(rows[0].patentNumber,'CN114466440B');assert.equal(rows[0].title,'发射功率控制方法');assert.match(rows[0].claimText,/^1\. 一种控制方法/m);assert.match(rows[0].claimText,/^2\. 根据权利要求1/m);assert.doesNotMatch(rows[0].claimText,/<div|seg-con/);
});

test('Patsnap HTML decoding preserves legal text and reports auth failures plainly',async()=>{
  assert.equal(patsnapText('<div>1. 装置包括 A&amp;B&nbsp;模块。</div>'),'1. 装置包括 A&B 模块。');
  const client=new PatsnapClient('bad-key',{fetchImpl:async()=>new Response(JSON.stringify({status:false,error_code:67200008,error_msg:'apikey not Pass and call failed!'}),{status:401})});
  await assert.rejects(()=>client.claims(['CN114466440B']),/API Key 无效/);
});

test('Patsnap automatic retrieval rejects application numbers before spending API quota',async()=>{
  let called=false;const client=new PatsnapClient('key',{fetchImpl:async()=>{called=true;return new Response('{}');}});
  await assert.rejects(()=>client.claims(['CN2018/116009']),/申请号/);assert.equal(called,false);
});
