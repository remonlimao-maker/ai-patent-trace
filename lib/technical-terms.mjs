// Canonical engineering vocabulary shared by web search, local recall and
// deterministic embeddings. It maps Chinese claim language and common English
// vendor wording onto the same concepts without sending patent text outside.
const CONCEPTS=[
  [/发送时间间隔|\bTTI\b|transmission time interval/iu,['transmission time interval','TTI']],
  [/调制编码方案|\bMCS\b|modulation and cod(?:ing|e) scheme/iu,['modulation and coding scheme','MCS adaptation']],
  [/数据量|业务量|流量负载|traffic (?:load|demand|volume)/iu,['data volume','traffic load','traffic demand']],
  [/时频资源|时域.*频域|time[- /]?frequency|time domain|frequency domain/iu,['time-frequency resource','time/frequency adaptation']],
  [/能耗|能量消耗|节能|energy (?:consumption|saving|efficiency)|power consumption/iu,['energy consumption','energy saving','energy efficiency']],
  [/发送策略|传输策略|调度策略|power-aware scheduling|energy-aware scheduling|transmission scheduling/iu,['transmission strategy','energy-aware scheduling','scheduling']],
  [/下行数据|下行信道|下行业务|downlink (?:data|channel|traffic)/iu,['downlink data','downlink scheduling']],
  [/发射功率|发送功率|transmit power|transmission power|power adaptation/iu,['transmit power','power adaptation']],
  [/开启的?天线|天线数目|天线列数|天线端口|active (?:transmit )?antenna|antenna (?:activation|adaptation|ports?)/iu,['active antenna ports','antenna adaptation','spatial adaptation']],
  [/信道质量|channel quality|service quality/iu,['channel quality','service quality']],
  [/误码率|block error rate|\bBLER\b/iu,['block error rate','BLER']],
  [/资源控制|资源分配|resource (?:control|allocation|orchestration)/iu,['resource control','resource allocation','resource orchestration']],
  [/桥接网络|电桥网络|混合耦合|hybrid coupler|bridge network/iu,['hybrid coupler','bridge network']],
  [/幅度|幅值|振幅|amplitude/iu,['amplitude control']],
  [/相位差|相位|phase/iu,['phase control']],
  [/矢量和|向量和|vector sum/iu,['vector signal combining']],
  [/合路|合成|组合.*信号|生成.*第三信号|第一信号.*第二信号.*处理|combine.*signal|signal combin|signal processing unit/iu,['RF signal combining']],
  [/波束赋形|波束成形|beamform/iu,['beamforming network']],
  [/射频链|radio frequency chain|RF chain/iu,['RF chain']],
  [/基带处理单元|射频拉远单元|\bBBU\b|\bRRU\b/iu,['BBU RRU']],
  [/多.*天线|天线.*多|multiple antenna|MIMO/iu,['multiple antennas']]
];

export function engineeringConceptTerms(...values){
  const corpus=values.flat().map(value=>String(value || '')).join(' '),seen=new Set(),terms=[];
  for(const [pattern,aliases] of CONCEPTS)if(pattern.test(corpus))for(const alias of aliases){const key=alias.toLocaleLowerCase();if(!seen.has(key)){seen.add(key);terms.push(alias);}}
  return terms;
}
