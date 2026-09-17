const $=selector=>document.querySelector(selector);
const esc=value=>String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const types={official_document:'厂商官方资料',manual:'产品手册 / 数据表',whitepaper:'技术白皮书',teardown:'拆解 / 逆向报告',expert_blog:'专家 / 工程博客',certification:'认证 / 测试报告',standard:'标准 / 规范',technical_media:'技术媒体 / 会议资料',other:'公开技术资料'};
const tiers={high:'高优先疑似相关',medium:'疑似相关',low:'弱相关',unrelated:'未召回专利',unrated:'待分级'};
const conclusions={undetermined:'尚无法律结论',insufficient_evidence:'证据不足',not_supported:'暂不支持',continue_investigation:'继续调查',potential_infringement:'存在侵权风险',infringement_opinion:'专家认为构成侵权'};
const state={items:[],query:'',tier:'all'};
const fmt=value=>value?new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'}):'来源未提供';
const safeURL=value=>{try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)?url.href:'#';}catch{return '#';}};

function candidateRow(candidate){
  const match=candidate.totalFeatures?`${candidate.matchedFeatures}/${candidate.totalFeatures} 项特征召回`:'专利全文相似候选';
  return `<li><div><strong>${esc(candidate.patentNumber || candidate.title || '候选专利')}</strong>${candidate.patentNumber&&candidate.title?`<span>${esc(candidate.title)}</span>`:''}<small>${esc(match)}${candidate.signals?.length?` · ${candidate.signals.slice(0,3).map(esc).join('、')}`:''}</small></div><b>${Number(candidate.score) || 0}<small>初筛分</small></b></li>`;
}

function evidenceCard(item){
  const analysis=item.analysis || {},source=item.source || {},review=item.review || {},href=safeURL(source.url),identity=[analysis.productName,analysis.model,analysis.version].filter(Boolean).join(' · ');
  return `<article class="evidence-card">
    <header><div><span class="type">${esc(types[item.sourceType] || types.other)}</span><h2>${esc(item.title)}</h2><p>${esc(item.company || '厂商待核实')}${identity?` · ${esc(identity)}`:''}</p></div><span class="tier ${esc(analysis.tier || 'unrated')}">${esc(tiers[analysis.tier] || tiers.unrated)}</span></header>
    <div class="facts"><span>公开于 ${fmt(item.publishedAt)}</span><span>来源日期 ${fmt(source.publishedDate)}</span><span>人工意见：${esc(conclusions[review.conclusion] || conclusions.undetermined)}</span></div>
    <section class="reason"><h3>疑似相关描述</h3><p>${esc(analysis.reason || '尚未提供公开说明。')}</p></section>
    ${analysis.quotes?.length?`<section class="quotes"><h3>公开资料中的相关文本</h3>${analysis.quotes.map(quote=>`<blockquote>${esc(quote)}</blockquote>`).join('')}</section>`:''}
    ${item.candidates?.length?`<section class="candidates"><h3>对应候选专利</h3><ul>${item.candidates.map(candidateRow).join('')}</ul></section>`:''}
    ${analysis.gaps?.length?`<section class="gaps"><h3>仍需人工核实</h3><ul>${analysis.gaps.map(gap=>`<li>${esc(gap)}</li>`).join('')}</ul></section>`:''}
    <footer><div><strong>${esc(source.domain || '公开来源')}</strong><small>内容指纹 ${esc(String(source.sha256 || '').slice(0,12))}</small></div>${href==='#'?'<span class="missing">原始链接缺失</span>':`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">打开原始资料 ↗</a>`}</footer>
  </article>`;
}

function visibleItems(){
  const query=state.query.trim().toLocaleLowerCase();
  return state.items.filter(item=>(state.tier==='all'||(item.analysis?.tier || 'unrated')===state.tier) && (!query||JSON.stringify(item).toLocaleLowerCase().includes(query)));
}

function render(){
  const items=visibleItems(),companies=new Set(state.items.map(item=>item.company).filter(Boolean)),patents=new Set(state.items.flatMap(item=>item.candidates || []).map(item=>item.patentNumber || item.title).filter(Boolean));
  $('#metrics').innerHTML=`<div><strong>${state.items.length}</strong><span>公开线索</span></div><div><strong>${companies.size}</strong><span>涉及厂商</span></div><div><strong>${patents.size}</strong><span>候选专利</span></div>`;
  $('#result-count').textContent=`显示 ${items.length} / ${state.items.length} 条`;
  $('#content').innerHTML=items.length?`<div class="evidence-list">${items.map(evidenceCard).join('')}</div>`:`<div class="empty"><strong>${state.items.length?'没有符合筛选条件的线索':'暂时没有公开线索'}</strong><p>${state.items.length?'请调整搜索词或优先级。':'管理员完成具名人工复查并主动发布后，线索会显示在这里。'}</p></div>`;
}

async function boot(){
  try{const response=await fetch('/api/public/evidence');if(!response.ok)throw new Error();const data=await response.json();state.items=data.items || [];render();}
  catch{$('#content').innerHTML='<div class="empty error"><strong>暂时无法读取公开线索</strong><p>请稍后刷新，或联系系统管理员确认服务是否运行。</p></div>';}
}

$('#search').addEventListener('input',event=>{state.query=event.target.value;render();});
$('#tier').addEventListener('change',event=>{state.tier=event.target.value;render();});
boot();
