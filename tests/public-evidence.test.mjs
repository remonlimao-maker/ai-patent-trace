import test from 'node:test';
import assert from 'node:assert/strict';
import { publicEvidenceFeed, setEvidencePublication } from '../lib/public-evidence.mjs';

const evidence=()=>({
  id:'case-1',title:'X1 产品手册',currentSnapshotSha256:'sha-current',
  snapshots:[{sha256:'sha-current',title:'X1 产品手册',url:'https://docs.example.com/x1',domain:'docs.example.com',company:'Example',sourceType:'manual',kind:'web_extract',publishedDate:'2026-09-01',capturedAt:'2026-09-02T00:00:00.000Z',text:'X1 支持 5G NR 波束赋形并按终端反馈调整波束。其他公开说明文字。'}],
  consensus:{tier:'medium',reason:'公开手册描述了候选技术机制。',productName:'X1',model:'X1-Pro',quotes:['X1 支持 5G NR 波束赋形并按终端反馈调整波束。'],gaps:['核对全部必要技术特征'],provider:'deepseek',modelName:'private-model'},
  candidates:[{projectId:'secret-project-id',patentNumber:'CN123B',title:'波束控制专利',score:76,matchedFeatures:2,totalFeatures:4,signals:['波束赋形']}],
  humanReview:{status:'in_review',conclusion:'continue_investigation',reviewer:'',reviewerRole:'patent_engineer',note:'内部秘密备注',reviewedAt:null,humanAuthored:true}
});

test('public evidence requires named review and publishes a fixed sanitized snapshot',()=>{
  const value=evidence();
  assert.throws(()=>setEvidencePublication(value,{published:true}),/必须先保存具名人工复查意见/);
  value.humanReview.reviewer='李工';value.humanReview.reviewedAt='2026-09-03T00:00:00.000Z';
  setEvidencePublication(value,{published:true});
  const feed=publicEvidenceFeed([value]);assert.equal(feed.count,1);const item=feed.items[0];
  assert.equal(item.source.url,'https://docs.example.com/x1');assert.deepEqual(item.analysis.quotes,['X1 支持 5G NR 波束赋形并按终端反馈调整波束。']);
  const serialized=JSON.stringify(item);assert.doesNotMatch(serialized,/内部秘密备注|李工|private-model|secret-project-id/);assert.ok(!('text' in item));
  value.consensus.reason='扫描更新后的内部判断';value.snapshots.push({...value.snapshots[0],sha256:'new',text:'不应自动公开的新正文'});value.currentSnapshotSha256='new';
  assert.equal(publicEvidenceFeed([value]).items[0].analysis.reason,'公开手册描述了候选技术机制。');
  setEvidencePublication(value,{published:false});assert.equal(publicEvidenceFeed([value]).count,0);
});
