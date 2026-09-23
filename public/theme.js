import { RELEVANCE_TIERS, relevanceTier } from './relevance.js';

export const PATENT_THEMES=['节能与功率控制类','资源分配与调度类','天线与波束类','射频器件类','数据传输与协议类','信号处理与同步类','网络架构与接入类','网络运营与管理类','其他 / 待分类'];

const rules=[
  ['节能与功率控制类',/功耗|省电|节能|休眠|唤醒|功率|eirp|power consumption|power control/u],
  ['资源分配与调度类',/调度|无线资源|资源分配|载波|\bbwp\b|小区标识|控制信道|resource allocation|scheduling/u],
  ['天线与波束类',/天线|波束|馈电|antenna|beamforming/u],
  ['射频器件类',/射频|滤波器|谐振器|收发器|收发信机|功放|\bpa\b|微波|radio frequency/u],
  ['数据传输与协议类',/数据发送|数据传输|数据收发|物理层数据|协议|路由|建链|信道编码|data transmission/u],
  ['信号处理与同步类',/信号处理|数据处理|数据降维|时钟同步|参考信号|signal processing|synchronization/u],
  ['网络架构与接入类',/组网|网络共享|网络控制器|接入|基站系统|多模基站|\bbbu\b|\brru\b|\bggsn\b|核心网络|网络节点|小区组网/u],
  ['网络运营与管理类',/计费|许可证|用户管理|用户归属地|策略获取|业务管理|billing|license/u]
];

const classify=text=>rules.find(([,pattern])=>pattern.test(String(text || '').toLowerCase()))?.[0];

export function patentTheme(patent={}){
  if(PATENT_THEMES.includes(patent.reviewTheme))return patent.reviewTheme;
  if(PATENT_THEMES.includes(patent.theme))return patent.theme;
  // The title expresses the invention's primary subject. If it is generic
  // (e.g. "一种通信方法"), use the first independent claim before falling back.
  return classify(patent.title) || classify((patent.claims || []).find(claim=>!claim.parentNumbers?.length)?.text || patent.claimText?.slice(0,1800)) || classify(patent.technicalFocus) || '其他 / 待分类';
}

export function groupPatentThemes(patentGroups=[]){
  const groups=new Map();
  for(const patentGroup of patentGroups){
    const name=patentTheme(patentGroup.patent),theme=groups.get(name) || {name,patents:[],...Object.fromEntries(RELEVANCE_TIERS.map(tier=>[tier,0])),relations:0};
    const counts=patentGroup.summary || patentGroup.items.reduce((total,item)=>{total[relevanceTier(item.triage)]++;return total;},Object.fromEntries(RELEVANCE_TIERS.map(tier=>[tier,0])));
    theme.patents.push(patentGroup);for(const tier of RELEVANCE_TIERS)theme[tier]+=Number(counts[tier]) || 0;
    theme.relations+=Number(counts.relations) || patentGroup.items.length;
    groups.set(name,theme);
  }
  for(const theme of groups.values())theme.patents.sort((a,b)=>{
    const left=a.summary || {},right=b.summary || {};
    return RELEVANCE_TIERS.reduce((result,tier)=>result || (Number(right[tier])||0)-(Number(left[tier])||0),0) || (Number(a.index)||0)-(Number(b.index)||0);
  });
  return [...groups.values()].sort((a,b)=>RELEVANCE_TIERS.reduce((result,tier)=>result || b[tier]-a[tier],0) || PATENT_THEMES.indexOf(a.name)-PATENT_THEMES.indexOf(b.name));
}
