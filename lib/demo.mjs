import { id, now, source, validateClaims, validateMappings } from './domain.mjs';

export function createDemo() {
  const texts=[
    '1. 一种由用户设备执行的无线通信方法，包括：接收基站发送的无线资源控制 RRC 配置，所述 RRC 配置包含信道状态信息参考信号 CSI-RS 的资源配置；',
    '根据所述资源配置接收 CSI-RS，并通过信道测量确定信道质量指示 CQI；',
    '接收基站发送的下行控制信息 DCI，所述 DCI 包含用于触发非周期性信道状态信息 CSI 报告的 CSI 请求字段；',
    '根据所述 CSI 请求字段的取值选择预配置的触发状态，并确定与所述触发状态关联的 CSI 报告配置；',
    '按照所述 CSI 报告配置，在物理上行共享信道 PUSCH 上发送包含秩指示 RI、预编码矩阵指示 PMI 和所述 CQI 的非周期性 CSI 报告。'
  ];
  const claimText=texts.join('\n');
  const labels=['UE 接收 RRC / CSI-RS 配置','CSI-RS 测量与 CQI 计算','DCI 触发非周期 CSI','请求字段与触发状态映射','PUSCH 上报 RI / PMI / CQI'];
  const claims=validateClaims([{number:'1',text:claimText,parentNumbers:[],dependencyMode:'all',features:texts.map((text,i)=>({text,label:labels[i]}))}],claimText);
  const definitions=[
    {name:'5G NR 工业通信模组',company:'曜联通信（虚构）',model:'Astra X1',version:'FW 2.1 · 虚构演示',
      text:'【虚构产品资料，不是真实测试结果】Astra X1 是一款 5G NR 工业通信模组，作为用户设备 UE 工作。Astra X1 接收基站发送的 RRC 配置，配置中包含 CSI-RS 资源参数。模组根据配置接收 CSI-RS，通过信道测量计算 CQI。模组解码基站 DCI 中的 CSI 请求字段，以触发非周期性 CSI 报告。CSI 请求字段的取值映射到预配置的触发状态，再确定与该状态关联的 CSI 报告配置。测试记录显示 CSI 报告在 PUSCH 上传输，并包含 RI 和 CQI；本资料未披露 PMI 字段。',
      statuses:['direct','direct','direct','direct','unknown'],
      quotes:['Astra X1 接收基站发送的 RRC 配置，配置中包含 CSI-RS 资源参数。','模组根据配置接收 CSI-RS，通过信道测量计算 CQI。','模组解码基站 DCI 中的 CSI 请求字段，以触发非周期性 CSI 报告。','CSI 请求字段的取值映射到预配置的触发状态，再确定与该状态关联的 CSI 报告配置。',''],
      reasons:['资料明确了执行主体为 UE，并披露 RRC 与 CSI-RS 资源配置。','测量参考信号与 CQI 计算有明确描述。','DCI 请求字段与非周期触发关系均有明确描述。','字段取值、触发状态和报告配置的映射关系得到披露。','仅披露 PUSCH、RI 和 CQI，无法确认同一报告包含 PMI。'],
      gaps:['','','','','取得 Astra X1 FW 2.1 的 RRC 配置、DCI 解码与 CSI 报告日志，核查 reportQuantity 和 PMI 内容。']},
    {name:'5G 固定无线接入终端',company:'弦波科技（虚构）',model:'Orbit C2',version:'FW 1.4 · 虚构演示',
      text:'【虚构产品资料，不是真实测试结果】Orbit C2 是 5G 固定无线接入终端，执行 UE 侧功能。终端接收基站 RRC 消息，其中包含 CSI-RS 资源配置。终端对配置的 CSI-RS 进行测量，得到 CQI。产品宣称支持非周期性 CSI，但未描述相应 DCI 字段。当前固件只启用一个固定的 CSI 报告配置，CSI 请求字段取值不参与报告配置选择。本页未披露上报信道及 RI、PMI 字段。',
      statuses:['direct','direct','indirect','contradictory','unknown'],
      quotes:['终端接收基站 RRC 消息，其中包含 CSI-RS 资源配置。','终端对配置的 CSI-RS 进行测量，得到 CQI。','产品宣称支持非周期性 CSI，但未描述相应 DCI 字段。','当前固件只启用一个固定的 CSI 报告配置，CSI 请求字段取值不参与报告配置选择。',''],
      reasons:['UE 执行主体及 RRC 配置内容得到披露。','测量对象和输出参数有直接描述。','能力声明未证明 DCI CSI 请求字段及触发机制。','资料明确披露固定配置，与请求字段参与配置选择存在差异；等同问题需另行复核。','上报信道和完整字段组合均未披露。'],
      gaps:['','','取得该版本 UE 的 DCI 与报告触发日志。','核查其他工作模式及配置选项，并由专业人员评估该差异。','取得 PUSCH 解码与 CSI 报告字段记录。']},
    {name:'5G NR 基带评估平台',company:'频序半导体（虚构）',model:'Nova B3',version:'SDK 3.0 · 虚构演示',
      text:'【虚构产品资料，不是真实测试结果】Nova B3 是 5G NR 基带评估平台，运行 UE 协议栈。UE 协议栈接收基站 RRC 下发的 CSI-RS 资源配置。物理层对 CSI-RS 进行测量，并计算 CQI。平台宣称支持多种 CSI 配置和自适应报告选择。该介绍未披露 DCI 字段、触发状态映射、实际传输信道或 PMI 等报告字段。',
      statuses:['direct','direct','unknown','indirect','unknown'],
      quotes:['UE 协议栈接收基站 RRC 下发的 CSI-RS 资源配置。','物理层对 CSI-RS 进行测量，并计算 CQI。','','平台宣称支持多种 CSI 配置和自适应报告选择。',''],
      reasons:['协议执行主体及资源配置有直接描述。','测量流程和 CQI 计算有直接描述。','未披露 DCI 请求字段及非周期触发。','通用能力宣传不能证明具体的字段与触发状态映射。','未披露 PUSCH 及 RI、PMI、CQI 的报告组合。'],
      gaps:['','','获取 SDK 3.0 协议日志和 DCI 处理说明。','核查 CSI-AperiodicTriggerState 与报告配置关联实现。','获取对应功能配置下的 CSI 报告字段与信道记录。']}
  ];
  const products=definitions.map((d,i)=>({id:id(),name:d.name,company:d.company,model:d.model,version:d.version,url:'',market:'中国（演示）',identityStatus:'unverified',createdAt:now(),
    sources:[source({title:`${d.model} 协议功能说明 · 虚构样本`,text:d.text,kind:'demo',locator:`演示资料 ${i+1} · UE 协议功能`})]}));
  const mappings=products.flatMap((p,i)=>validateMappings(definitions[i].statuses.map((status,j)=>({featureId:`C1-F${j+1}`,status,reason:definitions[i].reasons[j],gap:definitions[i].gaps[j],
    evidence:definitions[i].quotes[j]?[{sourceId:p.sources[0].id,quote:definitions[i].quotes[j],locator:'UE 协议功能段落'}]:[]})),claims,p));
  return {id:id(),title:'5G NR · 非周期 CSI 上报调查',patentNumber:'DEMO-NR-001',jurisdiction:'中国',patentType:'invention',technicalFocus:'5G NR · UE / PHY / RRC',legalStatus:'unverified',legalNote:'无线通信流程演示，不对应真实专利，未进行新颖性或标准必要性分析。',legalCheckedAt:null,
    claimText,claims,claimsApproved:false,claimsApprovedAt:null,claimsApprovedBy:'',products,mappings,mappingHistory:[],searchPlan:['5G NR UE 模组 DCI 非周期 CSI PUSCH 技术手册','"CSI request" "aperiodic" "modem" technical documentation','"CSI-AperiodicTriggerState" UE implementation report configuration'],isDemo:true,demoVersion:2,createdAt:now(),updatedAt:now(),fileId:null};
}
