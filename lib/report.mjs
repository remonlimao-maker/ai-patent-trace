import { STATUS_LABELS, productSummary } from './domain.mjs';

const cell=value=>String(value || '').replace(/\|/g,'\\|').replace(/[\r\n]+/g,' ');
export function markdownReport(p) {
  const lines=[`# ${p.title}`, '',p.isDemo?'**虚构演示报告：所有专利、公司和产品均为示例。**':'**调查工作底稿：技术比对结果供人工复核，不是侵权认定。**','',
    `- 专利号：${p.patentNumber || '未填写'}`,`- 目标市场：${p.jurisdiction}`,`- 法律状态：${p.legalStatus==='unverified'?'尚未核实':p.legalStatus}`,`- 法律状态记录：${p.legalNote || '未填写'}`,
    `- 权利要求拆解：${p.claimsApproved?`已人工核对并启用（${p.claimsApprovedBy || '未记录账号'} · ${p.claimsApprovedAt || '未记录时间'}）`:'待人工核对'}`,`- 导出时间：${new Date().toISOString()}`,'',
    '相同或等同技术特征覆盖只是分析的一部分。实施行为、地域、相关期间的权利状态、许可及抗辩等事项需进一步核查。',''];
  for(const c of p.claims){lines.push(`## 权利要求 ${c.number}`,'',c.text,'',`引用：${c.parentNumbers.join(', ') || '无'}；引用关系：${c.dependencyMode==='any'?'择一':'同时'}`,'');if(c.coverageWarning)lines.push(`拆解提示：${c.coverageWarning}`,'');}
  for(const product of p.products) {
    const summary=productSummary(p,product);
    lines.push(`## ${product.company} · ${product.model}`,'',`产品：${product.name}；版本：${product.version || '待核实'}；身份：${product.identityStatus==='confirmed'?'已人工核实':'待核实'}`,'',`调查建议：${summary.label}。覆盖度仅表示原文明示特征比例，不表示侵权概率。`,'',
      '| 技术特征 | 当前判断 | 理由 | 引用原文 | 待补证 | 人工复核 |','| --- | --- | --- | --- | --- | --- |');
    for(const c of p.claims)for(const f of c.features){
      const r=p.mappings.find(m=>m.productId===product.id && m.featureId===f.id);
      const quotes=r?.evidence.map(e=>`${e.quote}（来源 ${e.sourceId}；${e.locator || '未提供定位'}）`).join('；') || '';
      lines.push(`| ${cell(f.id+' '+f.text)} | ${STATUS_LABELS[r?.review?.status || r?.status || 'unknown']} | ${cell([r?.reason,...(r?.validationNotes || [])].filter(Boolean).join('；'))} | ${cell(quotes)} | ${cell(r?.gap)} | ${cell(r?.review ? r.review.note+' / '+r.review.reviewedAt:'未复核')} |`);
    }
    lines.push('','### 证据来源','');
    for(const s of product.sources)lines.push(`- **${s.title}**（${s.id}）`, `  - 地址：${s.url || '本地导入 / 演示资料'}`,`  - 类型：${s.kind}；采集时间：${s.capturedAt}`,`  - 文本 SHA-256：${s.sha256}`,`  - 定位：${s.locator || '未提供'}`);
    lines.push('');
  }
  lines.push('## 检索策略','',...p.searchPlan.map(q=>`- ${q}`),'','网页资料保存的是服务商提取的文本；摘要会单独标记。文本哈希用于版本追溯，正式证据保全需另行安排。','');
  return lines.join('\n');
}
export function csvReport(p) {
  const quote=value=>{let text=String(value || '');if(/^\s*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
  const lines=[['项目','演示数据','专利号','市场','产品','型号','版本','技术特征编号','技术特征原文','判断','理由','证据原文','来源地址','待补证','复核备注']];
  for(const product of p.products)for(const claim of p.claims)for(const f of claim.features){
    const r=p.mappings.find(m=>m.productId===product.id && m.featureId===f.id);
    lines.push([p.title,p.isDemo?'是':'否',p.patentNumber,p.jurisdiction,product.name,product.model,product.version,f.id,f.text,STATUS_LABELS[r?.review?.status || r?.status || 'unknown'],r?.reason,
      r?.evidence.map(e=>e.quote).join('\n'),r?.evidence.map(e=>product.sources.find(s=>s.id===e.sourceId)?.url || '本地资料').join('\n'),r?.gap,r?.review?.note]);
  }
  return '\ufeff'+lines.map(row=>row.map(quote).join(',')).join('\r\n');
}
