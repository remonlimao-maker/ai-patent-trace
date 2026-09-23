import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const directory=process.env.PATENT_TRACE_DATA_DIR || '/app/data';
const progress=JSON.parse(readFileSync(join(directory,'legacy-affected-review-progress.json'),'utf8'));
const report=(status,extra={})=>console.log(JSON.stringify({status,...extra}));

if(progress.affected!==713 || progress.eligible!==692 || progress.ignored!==16 || progress.qualityRejected!==5)
  throw new Error('专项补审范围已变化；未启动普通补审，请人工核对');
if(progress.status!=='completed'){
  report(['running','queued'].includes(progress.status)?'waiting_for_legacy':'legacy_not_completed',{
    legacyStatus:progress.status,resolved:progress.resolved,remaining:progress.unresolved
  });
  process.exit(0);
}
if(progress.resolved!==692 || progress.unresolved!==0)
  throw new Error('专项补审状态与配对数量不一致；未启动普通补审');

const db=new DatabaseSync(join(directory,'patent-trace.sqlite'),{readOnly:true});
const scanRuns=db.prepare('SELECT body FROM scan_runs').all().map(row=>JSON.parse(row.body));
const analysisRuns=db.prepare('SELECT body FROM runs').all().map(row=>JSON.parse(row.body));
db.close();
const active=new Set(['queued','running','cancelling']);
const previous=scanRuns.find(run=>run.trigger==='review_pending_all' && Date.parse(run.createdAt || 0)>=Date.parse(progress.updatedAt || 0));
if(previous){
  report('already_started',{runId:previous.id,runStatus:previous.status,pendingCount:previous.pendingCount});
  process.exit(0);
}
if(scanRuns.some(run=>active.has(run.status)) || analysisRuns.some(run=>active.has(run.status))){
  report('waiting_for_idle');
  process.exit(0);
}

const base='http://127.0.0.1:4317';
const username=process.env.PATENT_TRACE_ACCESS_USERNAME || 'team';
const password=process.env.PATENT_TRACE_ACCESS_PASSWORD;
if(!password)throw new Error('服务器未提供登录密码；未启动普通补审');
const json=async(response,label)=>{
  const value=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(`${label}失败：HTTP ${response.status} ${String(value?.error || value?.message || '').slice(0,160)}`);
  return value;
};
const login=await fetch(`${base}/api/auth/login`,{
  method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({username,password}),signal:AbortSignal.timeout(15000)
});
await json(login,'登录');
const cookie=login.headers.get('set-cookie')?.split(';',1)[0];
if(!cookie)throw new Error('登录未返回会话 Cookie；未启动普通补审');
const session=await json(await fetch(`${base}/api/session`,{
  headers:{cookie},signal:AbortSignal.timeout(15000)
}),'读取会话');
if(!session.token)throw new Error('会话缺少操作令牌；未启动普通补审');
const response=await fetch(`${base}/api/monitoring/review-pending`,{
  method:'POST',headers:{cookie,'x-app-token':session.token,'content-type':'application/json'},
  body:JSON.stringify({mode:'all'}),signal:AbortSignal.timeout(60000)
});
if(response.status===400){
  const value=await response.json().catch(()=>null);
  if(String(value?.error || value?.message || '').includes('没有需要补齐')){
    report('nothing_pending');
    process.exit(0);
  }
  throw new Error(`启动普通补审失败：HTTP 400 ${String(value?.error || value?.message || '').slice(0,160)}`);
}
const run=await json(response,'启动普通补审');
report('started',{runId:run.id,runStatus:run.status,pendingCount:run.pendingCount});
