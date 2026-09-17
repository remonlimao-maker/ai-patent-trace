import { existsSync, readFileSync, writeFileSync, chmodSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from './domain.mjs';

export const MODEL_PROVIDERS=Object.freeze({
  openai:{label:'OpenAI',baseUrl:'https://api.openai.com/v1',apiStyle:'responses',model:''},
  deepseek:{label:'DeepSeek',baseUrl:'https://api.deepseek.com',apiStyle:'chat',model:'deepseek-flash'},
  zhipu_glm:{label:'智谱 GLM',baseUrl:'https://open.bigmodel.cn/api/paas/v4',apiStyle:'chat',model:'glm-5.3'},
  kimi_cn:{label:'Kimi（中国）',baseUrl:'https://api.moonshot.cn/v1',apiStyle:'chat',model:'kimi-k2.6'},
  kimi_global:{label:'Kimi（国际）',baseUrl:'https://api.moonshot.ai/v1',apiStyle:'chat',model:'kimi-k2.6'},
  custom:{label:'自定义兼容接口',baseUrl:'',apiStyle:'chat',model:''}
});

function inferProvider(baseUrl='') {
  const value=String(baseUrl).toLowerCase().replace(/\/+$/,'');
  if(value==='https://api.openai.com/v1')return 'openai';
  if(value==='https://api.deepseek.com' || value==='https://api.deepseek.com/v1')return 'deepseek';
  if(value==='https://open.bigmodel.cn/api/paas/v4' || value==='https://open.bigmodel.cn/api/coding/paas/v4')return 'zhipu_glm';
  if(value==='https://api.moonshot.cn/v1')return 'kimi_cn';
  if(value==='https://api.moonshot.ai/v1')return 'kimi_global';
  return 'custom';
}

export function loadEnv(directory) {
  const path=join(directory,'.env');
  if(!existsSync(path))return;
  for(const line of readFileSync(path,'utf8').split(/\r?\n/)) {
    const match=line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if(match && !Object.hasOwn(process.env,match[1]))process.env[match[1]]=match[2].replace(/^(["'])(.*)\1$/,'$2');
  }
}
export function settingsManager(directory) {
  const path=join(directory,'settings.json');
  let saved=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{};
  const persist=()=>{writeFileSync(path+'.tmp',JSON.stringify(saved,null,2),{mode:0o600});chmodSync(path+'.tmp',0o600);renameSync(path+'.tmp',path);};
  const agentRouting=()=>({submitterProvider:MODEL_PROVIDERS[saved.agentRouting?.submitterProvider]?saved.agentRouting.submitterProvider:'deepseek',reviewerProvider:MODEL_PROVIDERS[saved.agentRouting?.reviewerProvider]?saved.agentRouting.reviewerProvider:'deepseek'});
  const get=(requestedProvider='')=>{
    const configuredProvider=MODEL_PROVIDERS[process.env.PATENT_MODEL_PROVIDER]?process.env.PATENT_MODEL_PROVIDER:'openai', configuredPreset=MODEL_PROVIDERS[configuredProvider];
    const selected=MODEL_PROVIDERS[requestedProvider]?requestedProvider:(MODEL_PROVIDERS[saved.provider]?saved.provider:(saved.baseUrl?inferProvider(saved.baseUrl):configuredProvider));
    const preset=MODEL_PROVIDERS[selected],legacyProvider=inferProvider(saved.baseUrl || configuredPreset.baseUrl),legacyProfile=selected===legacyProvider?{baseUrl:saved.baseUrl,model:saved.model,apiStyle:saved.apiStyle}:{};
    const profile={...preset,...legacyProfile,...(saved.profiles?.[selected] || {})},envSelected=selected===configuredProvider;
    const envProvider=process.env.PATENT_MODEL_PROVIDER?configuredProvider:inferProvider(process.env.PATENT_MODEL_BASE_URL || 'https://api.openai.com/v1');
    const apiKey=saved.apiKeys?.[selected] ?? ((saved.apiKey && selected===legacyProvider?saved.apiKey:'') || (selected===envProvider?process.env.PATENT_MODEL_API_KEY || '':''));
    return {provider:selected,baseUrl:envSelected&&process.env.PATENT_MODEL_BASE_URL?process.env.PATENT_MODEL_BASE_URL:profile.baseUrl,
      model:envSelected&&process.env.PATENT_MODEL?process.env.PATENT_MODEL:profile.model,apiStyle:envSelected&&process.env.PATENT_API_STYLE?process.env.PATENT_API_STYLE:(selected==='custom'?profile.apiStyle:preset.apiStyle),
      apiKey,tavilyKey:process.env.TAVILY_API_KEY || saved.tavilyKey || '',agentRouting:agentRouting()};
  };
  const patentSource=()=>({provider:'patsnap',label:'智慧芽开放平台',apiKey:process.env.PATSNAP_API_KEY || saved.patsnapApiKey || '',endpoint:'https://connect.zhihuiya.com/shhgy/reportdata/patent-info'});
  const publicProfile=provider=>{const c=get(provider);return {provider,label:MODEL_PROVIDERS[provider].label,baseUrl:c.baseUrl,model:c.model,apiStyle:c.apiStyle,configured:Boolean(c.apiKey && c.model),hasApiKey:Boolean(c.apiKey),verifiedAt:saved.connectionTests?.models?.[provider]?.verifiedAt || null};};
  const publicView=()=>{const c=get(),providerProfiles=Object.fromEntries(Object.keys(MODEL_PROVIDERS).map(provider=>[provider,publicProfile(provider)])),routing=agentRouting(),submitter=providerProfiles[routing.submitterProvider],reviewer=providerProfiles[routing.reviewerProvider],credentialConflicts=[];
    const official=Object.keys(MODEL_PROVIDERS).filter(provider=>provider!=='custom');for(let i=0;i<official.length;i++)for(let j=i+1;j<official.length;j++){const left=get(official[i]),right=get(official[j]);if(left.apiKey && left.apiKey===right.apiKey)credentialConflicts.push({providers:[MODEL_PROVIDERS[official[i]].label,MODEL_PROVIDERS[official[j]].label]});}
    const source=patentSource();
    return {provider:c.provider,providerLabel:MODEL_PROVIDERS[c.provider].label,baseUrl:c.baseUrl,model:c.model,apiStyle:c.apiStyle,modelConfigured:Boolean(c.apiKey && c.model),hasApiKey:Boolean(c.apiKey),searchConfigured:Boolean(c.tavilyKey),providerProfiles,credentialConflicts,
    patentSource:{provider:source.provider,label:source.label,endpoint:source.endpoint,configured:Boolean(source.apiKey),hasApiKey:Boolean(source.apiKey),verifiedAt:saved.connectionTests?.patsnap?.verifiedAt || null},
    connectionTests:{modelVerifiedAt:saved.connectionTests?.models?.[c.provider]?.verifiedAt || null,searchVerifiedAt:saved.connectionTests?.search?.verifiedAt || null,patentVerifiedAt:saved.connectionTests?.patsnap?.verifiedAt || null},
    dualAgent:{ready:submitter.configured&&reviewer.configured,submitter:{provider:submitter.provider,label:`${submitter.label} 初筛 Agent`,model:submitter.model,configured:submitter.configured},reviewer:{provider:reviewer.provider,label:`${reviewer.label} 复核 Agent`,model:reviewer.model,configured:reviewer.configured}}};};
  const prepare=input=>{
    const current=get();
    const provider=String(input.provider ?? current.provider);
    if(!MODEL_PROVIDERS[provider])throw new AppError('未知的模型服务商');
    const changed=provider!==current.provider, preset=MODEL_PROVIDERS[provider],existingProfile=saved.profiles?.[provider],selectedCurrent=get(provider);
    const baseUrl=String(input.baseUrl ?? (existingProfile?.baseUrl || (changed?preset.baseUrl:selectedCurrent.baseUrl))).trim().replace(/\/+$/,'');
    let url;
    try{url=new URL(baseUrl);}catch{throw new AppError('模型接口地址无效');}
    if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash)throw new AppError('模型地址需使用 HTTPS，且不含密码、查询参数或片段');
    const requestedApiStyle=input.apiStyle ?? (existingProfile?.apiStyle || (changed?preset.apiStyle:selectedCurrent.apiStyle));
    if(!['responses','chat'].includes(requestedApiStyle))throw new AppError('未知的模型接口协议');
    const apiStyle=provider==='custom'?requestedApiStyle:preset.apiStyle;
    const model=String(input.model ?? (existingProfile?.model || (changed?preset.model:selectedCurrent.model))).trim().slice(0,160);
    for(const k of ['apiKey','tavilyKey'])if(input[k] && (typeof input[k]!=='string' || /[\r\n]/.test(input[k]) || input[k].length>4096))throw new AppError('密钥格式无效');
    const apiKeys={...(saved.apiKeys || {})};
    if(saved.apiKey)apiKeys[inferProvider(saved.baseUrl || current.baseUrl)] ||= saved.apiKey;
    let apiKey=apiKeys[provider] || '';
    if(input.apiKey)apiKey=input.apiKey.trim();
    if(input.clearApiKey===true)apiKey='';
    apiKeys[provider]=apiKey;
    if(apiKey && provider!=='custom'){
      const duplicate=Object.entries(apiKeys).find(([other,key])=>other!==provider && other!=='custom' && key && key===apiKey);
      if(duplicate)throw new AppError(`同一个 API Key 不能同时用于 ${MODEL_PROVIDERS[provider].label} 和 ${MODEL_PROVIDERS[duplicate[0]]?.label || duplicate[0]}；请为当前服务商填写其官方平台签发的密钥`);
    }
    let tavilyKey=input.tavilyKey?input.tavilyKey.trim():current.tavilyKey;
    if(input.clearTavilyKey===true)tavilyKey='';
    const routing=agentRouting(),submitterProvider=String(input.submitterProvider || routing.submitterProvider),reviewerProvider=String(input.reviewerProvider || routing.reviewerProvider);
    if(!MODEL_PROVIDERS[submitterProvider] || !MODEL_PROVIDERS[reviewerProvider])throw new AppError('双 Agent 路由中的模型服务商无效');
    const profiles={...(saved.profiles || {}),[provider]:{baseUrl,model,apiStyle}},connectionTests={...(saved.connectionTests || {}),models:{...(saved.connectionTests?.models || {})}};
    if(selectedCurrent.apiKey!==apiKey || selectedCurrent.model!==model || selectedCurrent.baseUrl!==baseUrl || selectedCurrent.apiStyle!==apiStyle)delete connectionTests.models[provider];
    if(current.tavilyKey!==tavilyKey)delete connectionTests.search;
    return {provider,next:{...saved,provider,profiles,apiKeys,tavilyKey,agentRouting:{submitterProvider,reviewerProvider},connectionTests}};
  };
  const save=input=>{const prepared=prepare(input);saved=prepared.next;persist();return publicView();};
  const prepareBatch=inputs=>{
    if(!Array.isArray(inputs) || !inputs.length || inputs.length>2)throw new AppError('待验证的模型配置数量无效');
    const original=saved,base=JSON.stringify(saved),providers=[];let next=saved;
    try{
      for(const input of inputs){saved=next;const prepared=prepare(input);next=prepared.next;providers.push(prepared.provider);}
      saved=next;
      return {base,next,providers,configs:providers.map(provider=>get(provider)),view:publicView()};
    } finally {saved=original;}
  };
  const preview=input=>prepareBatch([input]).configs[0];
  const commitPrepared=(prepared,verifiedProviders=[],searchVerified=false)=>{
    if(!prepared || prepared.base!==JSON.stringify(saved))throw new AppError('配置测试期间已被其他同事修改，请刷新后重试',409);
    const testedAt=new Date().toISOString(),connectionTests={...(prepared.next.connectionTests || {}),models:{...(prepared.next.connectionTests?.models || {})}};
    for(const provider of new Set(verifiedProviders))if(MODEL_PROVIDERS[provider])connectionTests.models[provider]={verifiedAt:testedAt};
    if(searchVerified)connectionTests.search={verifiedAt:testedAt};
    saved={...prepared.next,connectionTests};persist();return publicView();
  };
  const recordTest=(kind,provider='')=>{
    const testedAt=new Date().toISOString(),connectionTests={...(saved.connectionTests || {}),models:{...(saved.connectionTests?.models || {})}};
    if(kind==='model'){
      const selected=MODEL_PROVIDERS[provider]?provider:get().provider;
      connectionTests.models[selected]={verifiedAt:testedAt};
    } else if(kind==='search')connectionTests.search={verifiedAt:testedAt};
    else throw new AppError('未知的连接测试类型');
    saved={...saved,connectionTests};persist();return publicView();
  };
  const preparePatentSource=input=>{
    const current=patentSource();let apiKey=current.apiKey;
    if(process.env.PATSNAP_API_KEY && input.apiKey && input.apiKey.trim()!==process.env.PATSNAP_API_KEY)throw new AppError('智慧芽 API Key 当前由服务器环境变量管理，请在服务器 .env 中修改后重启服务');
    if(input.apiKey!==undefined && input.apiKey!==''){
      if(typeof input.apiKey!=='string' || /[\r\n]/.test(input.apiKey) || input.apiKey.length>4096)throw new AppError('智慧芽 API Key 格式无效');
      apiKey=input.apiKey.trim();
    }
    if(input.clearApiKey===true)apiKey='';
    if(!apiKey)throw new AppError('请填写智慧芽开放平台 API Key');
    const connectionTests={...(saved.connectionTests || {}),models:{...(saved.connectionTests?.models || {})}};
    if(current.apiKey!==apiKey)delete connectionTests.patsnap;
    return {base:JSON.stringify(saved),apiKey,next:{...saved,patsnapApiKey:apiKey,connectionTests}};
  };
  const commitPatentSource=prepared=>{
    if(!prepared || prepared.base!==JSON.stringify(saved))throw new AppError('配置测试期间已被其他同事修改，请刷新后重试',409);
    const connectionTests={...(prepared.next.connectionTests || {}),models:{...(prepared.next.connectionTests?.models || {})},patsnap:{verifiedAt:new Date().toISOString()}};
    saved={...prepared.next,connectionTests};persist();return publicView();
  };
  return {get,patentSource,publicView,save,preview,prepareBatch,commitPrepared,recordTest,preparePatentSource,commitPatentSource};
}
