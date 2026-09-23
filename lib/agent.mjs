import { id, now, source, normalize, splitPatentClaims, inferClaimDependency, validateClaims, validateMappings, AppError, productSummary, archiveMappings, matchTargetCompany, resetClaimsApproval } from './domain.mjs';
import { ModelClient, SearchClient, claimBreakdownSchema, planSchema, candidateSchema, mappingSchema } from './providers.mjs';
import { createDemo } from './demo.mjs';
import { hybridScreenEvidence, indexPatent } from './vector.mjs';
import { syncEvidenceCase } from './evidence-case.mjs';

const WIRELESS_CONTEXT=`本工作区专注无线通信专利。保留 UE / gNB / AP / STA 执行主体、PHY / MAC / RLC / PDCP / RRC 协议层、上下行方向、信道与参考信号、触发条件、时频资源、编码/反馈字段、时序、参数阈值以及产品固件版本。区分必选能力、可选功能、实际启用的配置和标准 Release。3GPP / ETSI / IEEE 标准仅作为解释背景，不能凭“符合5G/Wi-Fi标准”、认证、SEP声明或厂商持有专利就认定某型号实施了技术特征。标准必要性分析与产品侵权线索调查分开。需要补证时优先建议可对应型号及版本的 UE能力信息、RRC配置、协议日志、空口测试、芯片或协议栈技术资料。`;

const CLAIM_TASK=`只拆解输入中的这一项权利要求。系统已经锁定编号、完整原文，并在 dependencyHint 中用本地规则识别了独立/从属关系；不要改写该关系。不要返回或改写整项权利要求。每个 feature.text 必须逐字复制自 claimText 中的一段连续原文，不得改字、概括、翻译或补充标点；各 feature 应共同覆盖前序部分、执行主体、结构、关系、参数、步骤顺序、触发条件和功能限定。label 是简短中文名称。parentNumbers 和 dependencyMode 必须原样复制 dependencyHint。不要将说明书内容增加为权利要求限制。`;
const COMPARE_TASK=`逐项比对输入 features 与这一款、这一版本产品的 sources。每个特征只返回一行。direct 仅用于原文明示该特征全部限定（含结构、位置、参数与关系）；indirect 表示只能支持其中一部分或需要推断；unknown 表示无法判断；contradictory 表示资料明确披露相反情况。功能相似、营销口号和搜索摘要不能直接证明内部结构或算法。没有披露不等于不存在。evidence 只能引用当前产品给定的 sourceId；quote 必须逐字摘录对应原文，locator 只能使用资料真实包含的位置，不能编造页码。对缺口给出具体补证建议。不作侵权结论，不推断等同。不得混合其他型号或版本资料。`;

const yieldForRequests=()=>new Promise(resolve=>setImmediate(resolve));
const activeBatch=batch=>batch && ['queued','running','cancelling','rescreening'].includes(batch.status);
function mergeProjectScreening(existing,next,projectIds){const ids=new Set(projectIds);return [...(existing || []).filter(row=>!ids.has(row.projectId)),...next].sort((a,b)=>(b.score || 0)-(a.score || 0));}
function refreshScanRollup(item){
  const states=Object.values(item.patentStates || {}).filter(state=>state?.triage),rank={high:4,medium:3,low:2,unrelated:1},best=[...states].sort((left,right)=>Number(Boolean(right.suspicious))-Number(Boolean(left.suspicious)) || (rank[right.triage?.tier] || 0)-(rank[left.triage?.tier] || 0))[0];
  item.suspicious=states.some(state=>state.suspicious);item.triage=best?.triage || null;return item;
}
function resetProjectScanStates(item,projects,next){
  item.patentStates=item.patentStates && typeof item.patentStates==='object'?item.patentStates:{};
  for(const project of projects){const prior=item.patentStates[project.id],row=next.find(candidate=>candidate.projectId===project.id && candidate.status==='candidate');delete item.patentStates[project.id];if(!row)continue;item.patentStates[project.id]={status:prior?.status==='ignored'?'ignored':'new',triage:null,agentAssessments:[],suspicious:false,localScreening:{score:row.score,priority:row.priority || 'low',matchedFeatureIds:row.matchedFeatureIds || [],matchedRelationGroups:row.matchedRelationGroups || [],passages:row.passages || [],screenedAt:row.screenedAt},updatedAt:now()};}
  return refreshScanRollup(item);
}

export class Agent {
  constructor(store,getSettings,options={}) {this.store=store;this.getSettings=getSettings;this.controllers=new Map();this.parseBatch=null;this.canStart=options.canStart || (()=>true);this.modelFactory=options.modelFactory || ((s,a,c)=>new ModelClient(s,a,c));this.searchFactory=options.searchFactory || ((k,a,c)=>new SearchClient(k,a,c));}
  busy(){return this.controllers.size>0 || activeBatch(this.parseBatch);}
  batchStatus(){return this.parseBatch?structuredClone(this.parseBatch):null;}
  start(projectId,kind='analyze',options={}) {
    const project=this.store.project(projectId);
    this.store.assertIdle(projectId);
    if(activeBatch(this.parseBatch) && !options.fromBatch)throw new AppError('批量拆解正在运行，请等待完成或先停止批量任务',409);
    if(!this.canStart())throw new AppError('公开扫描正在运行，请等待完成或先停止扫描',409);
    if(!['parse','analyze','discover'].includes(kind))throw new AppError('未知的任务类型');
    if(this.controllers.size>=2)throw new AppError('已有两个任务运行中，请稍后重试',409);
    const sharedSettings=this.getSettings(),submitterProvider=sharedSettings.agentRouting?.submitterProvider,reviewerProvider=sharedSettings.agentRouting?.reviewerProvider;
    const settings=submitterProvider?this.getSettings(submitterProvider):sharedSettings;
    if(submitterProvider && reviewerProvider && submitterProvider!==reviewerProvider && settings.apiKey && settings.apiKey===this.getSettings(reviewerProvider).apiKey)throw new AppError('初筛 Agent 与复核 Agent 使用了相同的 API Key；DeepSeek 和智谱 GLM 必须分别填写各自平台签发的密钥');
    if(!project.isDemo) {
      if(!settings.apiKey || !settings.model)throw new AppError('请先配置模型 API，或使用演示项目体验流程');
      if(kind!=='parse' && !project.claimsApproved)throw new AppError('请先在“权利要求”页面确认拆解无误并启用，再开始产品分析');
      if(kind==='discover' && !settings.tavilyKey)throw new AppError('自动发现需要 Tavily 搜索密钥；可先添加产品资料并执行分析');
      if(kind==='analyze' && !project.products.length)throw new AppError('请先添加产品资料，或选择自动发现产品');
    }
    const run={id:id(),projectId,kind,status:'queued',stage:'queued',progress:0,createdAt:now(),finishedAt:null,events:[],error:null,deferRescreen:Boolean(options.deferRescreen),
      engine:project.isDemo?'demo-fixture':settings.apiStyle,model:project.isDemo?'固定演示样本':settings.model,calls:{model:0,search:0},limits:{model:110,search:6,products:6}};
    this.store.saveRun(run);
    const controller=new AbortController();this.controllers.set(run.id,controller);
    setImmediate(()=>this.execute(run,controller,settings));
    return run;
  }
  cancel(runId) {
    const run=this.store.run(runId);
    const controller=this.controllers.get(runId);
    if(controller) {controller.abort();run.status='cancelling';this.store.saveRun(run);}
    return this.store.run(runId);
  }
  async rescreenProjects(projects,checkpoint=()=>{},progress=()=>{}){
    const ids=projects.map(project=>project.id),documents=this.store.evidenceDocuments(),itemIds=this.store.scanItemIds(),total=documents.length+itemIds.length;let completed=0;
    for(const document of documents){checkpoint();const next=hybridScreenEvidence(this.store,document,projects);document.screening=mergeProjectScreening(document.screening,next,ids);this.store.saveEvidenceDocument(document);completed++;if(completed%2===0){progress(completed,total);await yieldForRequests();}}
    for(const itemId of itemIds){checkpoint();const item=this.store.scanItem(itemId),next=hybridScreenEvidence(this.store,item,projects);item.screening=mergeProjectScreening(item.screening,next,ids);resetProjectScanStates(item,projects,next);this.store.saveScanItem(item);syncEvidenceCase(this.store,item);completed++;if(completed%2===0){progress(completed,total);await yieldForRequests();}}
    return {documents:documents.length,scanItems:itemIds.length};
  }
  startParseBatch(projectIds){
    if(activeBatch(this.parseBatch))throw new AppError('已有批量拆解任务正在运行',409);
    if(this.controllers.size)throw new AppError('已有单件专利任务正在运行，请等待完成或先停止任务',409);
    if(!this.canStart())throw new AppError('公开扫描正在运行，请等待完成或先停止扫描',409);
    const unique=[...new Set(projectIds.map(String))].slice(0,200),projects=unique.map(projectId=>this.store.project(projectId));if(!projects.length)throw new AppError('当前没有剩余待拆解专利');
    for(const project of projects){if(project.isDemo)throw new AppError('演示专利不能加入批量拆解');const source=splitPatentClaims(project.claimText);if(project.claims.length>=source.length)throw new AppError(`${project.patentNumber || project.title} 已完成拆解，不需要加入剩余任务`);}
    const settings=this.getSettings(this.getSettings().agentRouting?.submitterProvider);if(!settings.apiKey || !settings.model)throw new AppError('请先配置初筛 Agent；权利要求拆解使用该模型');
    const batch={id:id(),status:'queued',stage:'queued',progress:0,total:projects.length,completed:0,failed:0,modelCalls:0,currentProjectId:null,currentRunId:null,createdAt:now(),startedAt:null,finishedAt:null,items:projects.map(project=>({projectId:project.id,patentNumber:project.patentNumber || '',title:project.title,status:'pending',runId:null,error:''}))};this.parseBatch=batch;setImmediate(()=>this.executeParseBatch(batch,projects));return this.batchStatus();
  }
  cancelParseBatch(batchId){if(!activeBatch(this.parseBatch) || this.parseBatch.id!==batchId)throw new AppError('批量拆解任务不存在或已经结束',404);this.parseBatch.status='cancelling';if(this.parseBatch.currentRunId)try{this.cancel(this.parseBatch.currentRunId);}catch{/* The current item may already have finished. */}return this.batchStatus();}
  async executeParseBatch(batch,projects){
    batch.status='running';batch.stage='parsing';batch.startedAt=now();
    try{
      for(let index=0;index<projects.length;index++){
        if(batch.status==='cancelling')break;const project=projects[index],item=batch.items[index];batch.currentProjectId=project.id;item.status='running';batch.progress=Math.round(index/Math.max(projects.length,1)*85);
        try{const run=this.start(project.id,'parse',{fromBatch:true,deferRescreen:true});batch.currentRunId=run.id;item.runId=run.id;while(this.controllers.has(run.id))await new Promise(resolve=>setTimeout(resolve,250));const ended=this.store.run(run.id);batch.modelCalls+=Number(ended.calls?.model) || 0;if(ended.status==='completed'){item.status='completed';batch.completed++;}else{item.status=ended.status==='cancelled'?'cancelled':'failed';item.error=ended.error || '拆解未完成';batch.failed++;}}
        catch(error){item.status='failed';item.error=error instanceof AppError?error.message:'拆解启动失败';batch.failed++;}
        finally{batch.currentRunId=null;batch.currentProjectId=null;batch.progress=Math.round((index+1)/Math.max(projects.length,1)*85);}
      }
      batch.status=batch.status==='cancelling'?'cancelled':'completed';
    }catch(error){
      if(batch.status==='cancelling')batch.status='cancelled';
      else{batch.status='failed';batch.error=error instanceof AppError?error.message:'批量拆解收尾失败；已成功拆解的数据仍已保存';}
    }finally{
      batch.stage=batch.status;batch.progress=100;batch.finishedAt=now();batch.currentProjectId=null;batch.currentRunId=null;
    }
  }
  close(){if(activeBatch(this.parseBatch))this.parseBatch.status='cancelling';for(const controller of this.controllers.values())controller.abort();}
  async execute(run,controller,settings) {
    const signal=controller.signal;
    const checkpoint=()=>{if(signal.aborted)throw new AppError('任务已停止');};
    const log=(stage,message,progress)=>{checkpoint();run.status='running';run.stage=stage;run.progress=progress;run.events.push({at:now(),stage,message});this.store.saveRun(run);};
    const call=type=>{checkpoint();if(run.calls[type]>=run.limits[type])throw new AppError('已达到本次调用上限，现有结果已保留');run.calls[type]++;this.store.saveRun(run);};
    const save=p=>{checkpoint();this.store.saveProject(p);};
    try {
      let p=this.store.project(run.projectId);
      if(p.isDemo) {
        const labels=[['claims','读取虚构权利要求并核验 5 项技术特征',18],['planning','展示预置检索策略；演示不会联网',35],['discovery','载入 3 款虚构产品和演示资料',56],['comparison','校验每条原文引用，生成 15 条比对记录',82],['review','标记证据缺口和相反证据',95]];
        for(const [stage,message,progress] of labels) {log(stage,message,progress);await new Promise(resolve=>setTimeout(resolve,450));checkpoint();}
        const fixture=createDemo();
        // Re-running demo does not silently discard a user's annotations.
        if(!p.mappings.length){p.claims=fixture.claims;p.products=fixture.products;p.mappings=fixture.mappings;p.searchPlan=fixture.searchPlan;save(p);}
      } else {
        const model=this.modelFactory(settings,signal,call);
        const search=this.searchFactory(settings.tavilyKey,signal,call);
        const sourceClaims=splitPatentClaims(p.claimText),sourceOrder=new Map(sourceClaims.map((claim,index)=>[claim.number,index]));
        let parsed=[];const reusable=new Map();
        for(const stored of p.claims || []){
          const sourceClaim=sourceClaims.find(item=>item.number===stored.number);
          if(!sourceClaim || normalize(sourceClaim.text)!==normalize(stored.text) || !(stored.features || []).length || !stored.features.every(feature=>normalize(sourceClaim.text).includes(normalize(feature.text))))continue;
          const dependencyHint=inferClaimDependency(sourceClaim.text,sourceClaim.number);reusable.set(stored.number,{...stored,text:sourceClaim.text,parentNumbers:dependencyHint.parentNumbers,dependencyMode:dependencyHint.dependencyMode,dependencySource:'local_rule'});
        }
        const complete=reusable.size===sourceClaims.length;
        if(run.kind==='parse' || !complete) {
          if(run.kind==='parse' && complete){reusable.clear();if(p.mappings.length)archiveMappings(p,'权利要求重新拆解');}
          p.claims=[...reusable.values()].sort((a,b)=>(sourceOrder.get(a.number) ?? 999)-(sourceOrder.get(b.number) ?? 999));resetClaimsApproval(p);save(p);
          for(const claim of sourceClaims) {
            const prior=reusable.get(claim.number);
            if(prior)try{parsed=validateClaims([...parsed,prior].sort((a,b)=>(sourceOrder.get(a.number) ?? 999)-(sourceOrder.get(b.number) ?? 999)),p.claimText,{requireAll:false});continue;}catch{reusable.delete(claim.number);}
            const completed=parsed.length,progress=8+Math.round(completed/Math.max(sourceClaims.length,1)*11);
            log('claims',`正在拆解权利要求 ${claim.number}（${completed+1}/${sourceClaims.length}）；已完成部分会立即保存`,progress);
            const dependencyHint=inferClaimDependency(claim.text,claim.number);
            const output=await model.json(WIRELESS_CONTEXT+CLAIM_TASK,{technicalFocus:p.technicalFocus,claimNumber:claim.number,claimText:claim.text,dependencyHint,
              availablePriorClaims:sourceClaims.slice(0,sourceOrder.get(claim.number)).map(item=>item.number)},claimBreakdownSchema,`patent_claim_${claim.number}`);checkpoint();
            const candidate={number:claim.number,text:claim.text,parentNumbers:dependencyHint.parentNumbers,dependencyMode:dependencyHint.dependencyMode,dependencySource:'local_rule',features:output.features};
            parsed=validateClaims([...parsed,candidate].sort((a,b)=>(sourceOrder.get(a.number) ?? 999)-(sourceOrder.get(b.number) ?? 999)),p.claimText,{requireAll:false});
            const retained=new Map([...reusable.values(),...parsed].map(item=>[item.number,item]));p.claims=[...retained.values()].sort((a,b)=>(sourceOrder.get(a.number) ?? 999)-(sourceOrder.get(b.number) ?? 999));resetClaimsApproval(p);save(p);indexPatent(this.store,p);
            log('claims',`权利要求 ${claim.number} 已保存；累计 ${parsed.length}/${sourceClaims.length} 项`,8+Math.round(parsed.length/sourceClaims.length*11));
          }
          p.claims=validateClaims(parsed,p.claimText);save(p);indexPatent(this.store,p);
          log('claims',`已逐项保存 ${p.claims.length} 项权利要求、${p.claims.reduce((n,c)=>n+c.features.length,0)} 个技术特征；请先人工复核，确认启用时才更新这件专利与已存资料的本地匹配`,20);
        }
        if(run.kind!=='parse') {
          if(run.kind==='discover') {
            const rank={high:0,normal:1,watch:2};
            const activeCompanies=this.store.scope().targetCompanies.filter(company=>company.status==='active').sort((a,b)=>(rank[a.priority] ?? 1)-(rank[b.priority] ?? 1));
            log('planning',activeCompanies.length?`围绕 ${activeCompanies.length} 家目标厂商生成中英文产品检索词`:'将技术特征转换为中英文产品检索词',24);
            const plan=await model.json(WIRELESS_CONTEXT+'生成最多 4 条互补的产品检索 query，覆盖行业术语、结构、关系、参数和英文同义词。根据执行主体定位终端/模组/芯片、基站或Wi-Fi产品，以寻找具体型号的技术手册和实现资料为目标；至少两条检索包含协议缩写或信息元素名。如果提供了 targetCompanies，每条检索必须明确包含其中一家厂商的正式名称或别名。只返回 queries。',{title:p.title,technicalFocus:p.technicalFocus,market:p.jurisdiction,claims:p.claims,targetCompanies:activeCompanies.map(company=>({name:company.name,aliases:company.aliases,markets:company.markets,productLines:company.productLines}))},planSchema,'search_plan');checkpoint();
            p.searchPlan=[...new Set(plan.queries.map((query,index)=>{
              const value=query.trim();if(!value || !activeCompanies.length)return value;
              const hasScopedName=activeCompanies.some(company=>[company.name,...company.aliases].some(name=>value.toLocaleLowerCase().includes(name.toLocaleLowerCase())));
              const company=activeCompanies[index%Math.min(activeCompanies.length,4)];
              return hasScopedName?value:`"${company.name}" ${value}`;
            }).filter(Boolean))].slice(0,4);
            if(!p.searchPlan.length)throw new AppError('未能生成有效检索词，请核对权利要求');
            save(p);
            const collected=[];
            for(const [i,query] of p.searchPlan.entries()) {
              log('discovery',`检索 ${i+1}/${p.searchPlan.length}：${query}`,28+i*4);
              const results=await search.search(query);checkpoint();
              for(const result of results)if(!collected.some(s=>s.url===result.url)) {
                try{collected.push(source(result));}catch{/* A malformed remote document cannot become evidence. */}
              }
            }
            if(collected.length) {
              log('discovery',`从 ${collected.length} 份资料中识别具体产品型号`,46);
              const candidates=await model.json(WIRELESS_CONTEXT+'从资料中识别最多 6 款与专利相关的具体商业产品。仅使用可在正文核实的产品名称及型号；排除专利文献、新闻泛论和没有具体型号的目录。sourceId 必须来自输入；identityQuote 必须逐字引用包含型号的原文。model 不得为空。版本未知时 version 写“待核实”。一款产品只选一份初始资料。如果 targetCompanies 非空，只返回其中厂商的产品，company 使用给定正式名称或别名。',{market:p.jurisdiction,claims:p.claims,targetCompanies:activeCompanies.map(company=>({name:company.name,aliases:company.aliases})),sources:collected.map(s=>({...s,text:s.text.slice(0,18000)}))},candidateSchema,'product_candidates');checkpoint();
              let added=0;
              for(const candidate of candidates.products.slice(0,6)) {
                const s=collected.find(s=>s.id===candidate.sourceId);
                if(!s || !candidate.model.trim() || !normalize(candidate.identityQuote).includes(normalize(candidate.model)) || !normalize(s.text).includes(normalize(candidate.identityQuote)))continue;
                const target=activeCompanies.length?matchTargetCompany(candidate.company,activeCompanies):null;
                if(activeCompanies.length && !target)continue;
                const canonicalCompany=target?.name || candidate.company;
                if(p.products.some(x=>normalize(x.model)===normalize(candidate.model) && normalize(x.company)===normalize(canonicalCompany)))continue;
                if(p.products.length>=6)break;
                p.products.push({id:id(),name:candidate.name.slice(0,200),company:canonicalCompany.slice(0,200),targetCompanyId:target?.id || null,model:candidate.model.slice(0,200),version:candidate.version.slice(0,100),url:s.url,
                  market:p.jurisdiction,identityStatus:'unverified',identityQuote:candidate.identityQuote,sources:[s],createdAt:now()});added++;
              }
              save(p);log('discovery',`新增 ${added} 款候选产品；产品身份与销售地区仍需核实`,50);
            } else log('discovery','检索未返回可用资料，保留现有候选产品',50);
          }
          const candidates=p.products.slice(0,6);
          const compare=async product=>{
            const result=await model.json(WIRELESS_CONTEXT+COMPARE_TASK,{patentNumber:p.patentNumber,market:p.jurisdiction,product:{name:product.name,model:product.model,version:product.version},
              features:p.claims.flatMap(c=>c.features),sources:product.sources.map(s=>({...s,text:s.text.slice(0,22000)}))},mappingSchema,'feature_comparison');checkpoint();
            const rows=validateMappings(result.mappings,p.claims,product);
            archiveMappings(p,'产品重新分析',product.id);p.mappings=p.mappings.concat(rows);save(p);
          };
          for(const [i,product] of candidates.entries()) {
            if(!product.sources.length)continue;
            log('comparison',`逐项比对 ${product.model}（${i+1}/${candidates.length}），核验引用原文`,54+Math.round(i/Math.max(candidates.length,1)*28));
            await compare(product);
          }
          // One bounded gap-search per top candidate. Never turn a missing fact into a match.
          if(run.kind==='discover') {
            const targets=candidates.filter(x=>p.mappings.some(m=>m.productId===x.id && ['unknown','indirect'].includes(m.status))).sort((a,b)=>productSummary(p,b).coverage-productSummary(p,a).coverage).slice(0,2);
            for(const product of targets) {
              if(run.calls.search>=6)break;
              const row=p.mappings.find(m=>m.productId===product.id && ['unknown','indirect'].includes(m.status));
              const feature=p.claims.flatMap(c=>c.features).find(f=>f.id===row.featureId);
              const query=`"${product.company}" "${product.model}" ${feature.label} technical manual`;
              log('supplement',`围绕 ${product.model} 的缺口补充检索：${feature.label}`,88);
              let added=0;
              for(const result of await search.search(query)) {
                checkpoint();
                if(!normalize(result.text).toLowerCase().includes(normalize(product.model).toLowerCase()) || product.sources.some(s=>s.url===result.url) || product.sources.length>=4)continue;
                try{product.sources.push(source(result));added++;}catch{/* Skip malformed sources. */}
              }
              if(added){save(p);await compare(product);}else log('supplement',`${product.model} 未找到可核验的新资料，保留待补证状态`,91);
            }
          }
        }
      }
      checkpoint();log('review',run.kind==='parse'?'拆解结果已逐项保存。请复核技术特征、从属关系与原文覆盖':'结果已保存。请复核技术特征、产品身份、法律状态及证据缺口',98);
      run.status='completed';run.stage='completed';run.progress=100;
    } catch(error) {
      run.status=signal.aborted?'cancelled':'failed';
      run.error=error instanceof AppError?error.message:'任务处理失败，已完成的数据保留。请检查输入或重试。';
      if(run.kind==='parse' && !signal.aborted){const saved=this.store.project(run.projectId).claims.length;if(saved)run.error=`已保存 ${saved} 项拆解；${run.error}。再次点击“继续拆解”将从未完成项继续`;}
      run.events.push({at:now(),stage:run.status,message:run.error});
    } finally {
      run.finishedAt=now();this.store.saveRun(run);this.controllers.delete(run.id);
    }
  }
}
