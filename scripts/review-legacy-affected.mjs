import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { Scanner } from '../lib/scanner.mjs';
import { settingsManager } from '../lib/settings.mjs';

const LEGACY_MARKER='旧版初筛未逐一审查该专利，已恢复为待审查';
const ACTIVE_STATUSES=new Set(['queued','running','cancelling']);
const key=(itemId,projectId)=>`${itemId}::${projectId}`;
const sleep=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));

export function affectedPair(item,row){
  if(row?.status!=='candidate')return false;
  const state=item.patentStates?.[row.projectId];
  if(state?.reviewCorrection!==LEGACY_MARKER)return false;
  if(!state.triage)return true;
  const submitter=(state.agentAssessments || []).filter(assessment=>assessment.agentRole==='submitter' && (assessment.patentProjectIds || []).includes(row.projectId)).at(-1);
  if(!submitter)return true;
  if(!['high','medium'].includes(submitter.tier))return false;
  const submittedAt=Date.parse(submitter.assessedAt || '') || 0;
  return !(state.agentAssessments || []).some(assessment=>assessment.agentRole==='reviewer' && (assessment.patentProjectIds || []).includes(row.projectId) && (Date.parse(assessment.assessedAt || '') || 0)>=submittedAt);
}

export function eligibleAffectedPair(item,row){
  const state=item.patentStates?.[row?.projectId];
  return affectedPair(item,row) && item.status!=='ignored' && item.status!=='promoted' &&
    item.evidenceQuality?.accepted!==false && row.analysisLevel!=='claim_text' && state?.status!=='ignored';
}

export function affectedAudit(items){
  const result={affected:0,eligible:0,ignored:0,qualityRejected:0,otherExcluded:0,documents:new Set(),patents:new Set(),eligibleKeys:new Set()};
  for(const item of items)for(const row of item.screening || []){
    if(!affectedPair(item,row))continue;
    result.affected++;
    if(item.status==='ignored'){result.ignored++;continue;}
    if(item.evidenceQuality?.accepted===false){result.qualityRejected++;continue;}
    if(!eligibleAffectedPair(item,row)){result.otherExcluded++;continue;}
    result.eligible++;result.documents.add(item.id);result.patents.add(row.projectId);result.eligibleKeys.add(key(item.id,row.projectId));
  }
  return {...result,documents:result.documents.size,patents:result.patents.size,eligibleKeys:[...result.eligibleKeys]};
}

function batchOrder(scanner,left,right){
  const rows=item=>(item.screening || []).filter(row=>scanner.needsPatentReview(item,row));
  const retried=item=>rows(item).every(row=>Boolean(item.patentStates?.[row.projectId]?.lastAgentFailureAt));
  const priority=item=>Math.max(0,...rows(item).map(row=>(row.priority==='high'?25:row.priority==='medium'?10:0)+(Number(row.score) || 0)));
  return Number(retried(left))-Number(retried(right)) || priority(right)-priority(left) || String(left.capturedAt || '').localeCompare(String(right.capturedAt || ''));
}

async function waitForRun(store,id){
  while(true){
    const run=store.scanRun(id);
    if(['completed','failed','cancelled'].includes(run.status))return run;
    await sleep(1500);
  }
}

export async function main(args=process.argv.slice(2)){
  const execute=args.includes('--execute');
  if(args.some(arg=>arg!=='--execute' && !/^--batch-docs=\d+$/.test(arg) && !/^--first-item=[a-f0-9-]{36}$/.test(arg)))throw new Error('用法：node scripts/review-legacy-affected.mjs [--execute] [--batch-docs=5] [--first-item=<资料ID>]');
  const batchDocs=Number(args.find(arg=>arg.startsWith('--batch-docs='))?.split('=')[1] || 5);
  const firstItemId=args.find(arg=>arg.startsWith('--first-item='))?.split('=')[1] || '';
  if(!Number.isInteger(batchDocs) || batchDocs<1 || batchDocs>18)throw new Error('每批资料数须为 1–18');
  const directory=process.env.PATENT_TRACE_DATA_DIR || '/app/data';
  const db=new DatabaseSync(join(directory,'patent-trace.sqlite'),{readOnly:true});
  const audit=affectedAudit(db.prepare('SELECT body FROM scan_items').all().map(record=>JSON.parse(record.body)));
  db.close();
  if(!execute){console.log(JSON.stringify({mode:'dry-run',...audit,eligibleKeys:undefined}));return;}
  if(!audit.eligible)throw new Error('没有符合条件的旧版受影响配对');

  const store=new Store(directory),settings=settingsManager(directory),scanner=new Scanner(store,settings.get,{autoStart:false});
  const originalNeedsPatentReview=scanner.needsPatentReview.bind(scanner);
  const originalConfig=scanner.config.bind(scanner);
  const attempted=new Set(),runs=[];
  const progressPath=join(directory,'legacy-affected-review-progress.json');
  const previous=existsSync(progressPath)?JSON.parse(readFileSync(progressPath,'utf8')):null;
  const startedAt=previous?.startedAt || new Date().toISOString();
  const baseline={affected:previous?.affected || audit.affected,eligible:previous?.eligible || audit.eligible,ignored:previous?.ignored ?? audit.ignored,qualityRejected:previous?.qualityRejected ?? audit.qualityRejected};
  let prioritize=Boolean(firstItemId),priorityAttempts=0;
  let pass=1,status='running',message='';
  const remaining=()=>store.scanItems().flatMap(item=>(item.screening || []).filter(row=>eligibleAffectedPair(item,row) && originalNeedsPatentReview(item,row)).map(row=>key(item.id,row.projectId)));
  const snapshot=()=>{
    const unresolved=remaining(),allRuns=store.scanRuns().filter(run=>run.trigger==='legacy_affected_review' && run.createdAt>=startedAt);
    return {status,startedAt,updatedAt:new Date().toISOString(),pass,...baseline,
      resolved:baseline.eligible-unresolved.length,unresolved:unresolved.length,
      attempted:Math.min(baseline.eligible,(previous?.attempted || 0)+attempted.size),batches:allRuns.length,modelCalls:allRuns.reduce((total,run)=>total+(run.calls?.model || 0),0),submitterCalls:allRuns.reduce((total,run)=>total+(run.calls?.submitter || 0),0),reviewerCalls:allRuns.reduce((total,run)=>total+(run.calls?.reviewer || 0),0),
      currentRunId:runs.at(-1)?.status==='running'||runs.at(-1)?.status==='queued'?runs.at(-1).id:null,lastRun:runs.at(-1)?{id:runs.at(-1).id,status:runs.at(-1).status,screened:runs.at(-1).counts?.screened || 0,verified:runs.at(-1).counts?.verified || 0,submitterFailed:runs.at(-1).counts?.submitterFailed || 0,reviewerFailed:runs.at(-1).counts?.reviewerFailed || 0,error:runs.at(-1).error || null}:null,message};
  };
  const persist=()=>{const temporary=`${progressPath}.tmp`;writeFileSync(temporary,JSON.stringify(snapshot(),null,2),{mode:0o600});renameSync(temporary,progressPath);};
  try{
    if(store.scanRuns().some(run=>ACTIVE_STATUSES.has(run.status)))throw new Error('已有公开扫描或补审任务正在运行');
    if(store.db.prepare('SELECT body FROM runs').all().map(row=>JSON.parse(row.body)).some(run=>ACTIVE_STATUSES.has(run.status)))throw new Error('已有专利拆解或分析任务正在运行');
    const routing=settings.get().agentRouting,submitter=settings.get(routing.submitterProvider),reviewer=settings.get(routing.reviewerProvider);
    if(!submitter.apiKey || !submitter.model || !reviewer.apiKey || !reviewer.model)throw new Error('双 Agent 密钥或模型未配置，已停止，不会产生 API 费用');
    scanner.config=()=>({...originalConfig(),aiReviewLimit:batchDocs});
    scanner.needsPatentReview=(item,row)=>eligibleAffectedPair(item,row) && originalNeedsPatentReview(item,row) && !attempted.has(key(item.id,row.projectId));
    scanner.pendingReviewItems=()=>store.scanItems().filter(item=>(!prioritize || item.id===firstItemId) && (item.screening || []).some(row=>scanner.needsPatentReview(item,row)));
    if(prioritize && !scanner.pendingReviewItems().length)throw new Error('指定资料没有符合条件的旧版待审配对，未改变原队列');
    persist();
    for(pass=1;pass<=2;pass++){
      attempted.clear();
      while(true){
        const pending=scanner.pendingReviewItems().sort((left,right)=>batchOrder(scanner,left,right));
        if(!pending.length)break;
        const selected=pending.slice(0,batchDocs),selectedPairs=selected.flatMap(item=>(item.screening || []).filter(row=>scanner.needsPatentReview(item,row)).map(row=>key(item.id,row.projectId)));
        const run=scanner.startPendingReview({mode:'batch'});
        run.trigger='legacy_affected_review';store.saveScanRun(run);
        runs.push(run);message=`第 ${pass} 轮：正在审查 ${selected.length} 份资料、${selectedPairs.length} 个受影响配对`;persist();
        const finished=await waitForRun(store,run.id);runs[runs.length-1]=finished;
        for(const pair of selectedPairs)attempted.add(pair);
        if(prioritize){
          priorityAttempts++;
          const target=store.scanItem(firstItemId),stillPending=(target.screening || []).some(row=>eligibleAffectedPair(target,row) && originalNeedsPatentReview(target,row));
          if(stillPending && priorityAttempts<2){for(const pair of selectedPairs)attempted.delete(pair);}
          else prioritize=false;
        }
        message=`第 ${pass} 轮已完成一批；仍待处理 ${remaining().length} 个受影响配对`;
        console.log(JSON.stringify({runId:finished.id,status:finished.status,pairs:selectedPairs.length,screened:finished.counts?.screened || 0,verified:finished.counts?.verified || 0,failures:(finished.counts?.submitterFailed || 0)+(finished.counts?.reviewerFailed || 0),remaining:remaining().length}));
        persist();
        if(finished.status!=='completed')throw new Error(`专项补审中断：${finished.error || finished.status}`);
        if((finished.counts?.screened || 0)===0 && (finished.counts?.verified || 0)===0 && (finished.counts?.submitterFailed || 0)>=selectedPairs.length && !finished.calls?.reviewer)
          throw new Error('整批初筛调用全部失败，已停止后续费用消耗；请检查 API 账户或模型服务');
      }
      if(!remaining().length)break;
      if(pass===1){message=`首轮仍有 ${remaining().length} 个配对待复核，准备仅重试这些失败项`;persist();await sleep(10000);}
    }
    status=remaining().length?'partial':'completed';message=status==='completed'?'全部可审的旧版受影响配对已完成补审':'部分配对两轮后仍待审，请检查失败记录';persist();
    console.log(JSON.stringify(snapshot()));
  }catch(error){status='failed';message=String(error?.message || error);persist();console.error(message);process.exitCode=1;}
  finally{scanner.close();store.close();}
}

if(process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1])await main();
