import { AppError } from './domain.mjs';

export const PATSNAP_PATENT_INFO_URL='https://connect.zhihuiya.com/shhgy/reportdata/patent-info';
export const PATSNAP_PATENT_INFO_DOC_URL='https://open.zhihuiya.com/devportal/api-reference/shhgy/reportdata/patent-info';
const patentKey=value=>String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g,'');

function decodeEntities(value='') {
  const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu,(_match,entity)=>{
    if(entity[0]!=='#')return named[entity.toLowerCase()] ?? _match;
    const code=entity[1].toLowerCase()==='x'?Number.parseInt(entity.slice(2),16):Number.parseInt(entity.slice(1),10);
    try{return Number.isFinite(code)?String.fromCodePoint(code):_match;}catch{return _match;}
  });
}

export function patsnapText(value='') {
  return decodeEntities(String(value)
    .replace(/<br\s*\/?>/giu,'\n')
    .replace(/<\/(?:div|p|li|tr|h[1-6])\s*>/giu,'\n')
    .replace(/<[^>]*>/gu,''))
    .replace(/\u00a0/gu,' ')
    .replace(/[ \t]+\n/gu,'\n')
    .replace(/\n[ \t]+/gu,'\n')
    .replace(/\n{3,}/gu,'\n\n')
    .trim();
}

function responseRows(payload) {
  const candidates=[payload?.data?.data,payload?.data?.results,payload?.data,payload?.results,payload];
  return candidates.find(Array.isArray) || [];
}

function firstText(record,keys) {
  for(const key of keys){const value=record?.[key];if(typeof value==='string' && value.trim())return value;}
  return '';
}

function claimValue(record) {
  const direct=firstText(record,['cl','claims_cn','claim_text_cn','claims','claim_text','claimText']);
  if(direct)return direct;
  for(const value of [record?.claims,record?.claim_text])if(Array.isArray(value)){
    const preferred=value.find(item=>/^(?:cn|zh|zh-cn)$/i.test(String(item?.lang || item?.language || ''))) || value[0];
    const text=firstText(preferred,['claim_text','text','value','content']);if(text)return text;
  }
  return '';
}

export class PatsnapClient {
  constructor(apiKey,options={}) {
    this.apiKey=String(apiKey || '').trim();
    this.fetchImpl=options.fetchImpl || globalThis.fetch;
    this.timeout=Math.max(1000,Math.min(120000,Number(options.timeout) || 45000));
  }
  async claims(patentNumbers) {
    if(!this.apiKey)throw new AppError('请先在连接设置中配置智慧芽开放平台 API Key');
    const numbers=[...new Set((Array.isArray(patentNumbers)?patentNumbers:[patentNumbers]).map(value=>String(value || '').trim()).filter(Boolean))];
    if(!numbers.length || numbers.length>100)throw new AppError('每次需提供 1–100 个公开（公告）号');
    for(const number of numbers)if(!/^[A-Z]{2}\d{6,16}[A-Z]\d?$/i.test(number.replace(/[ .-]/g,'')))throw new AppError(`“${number}”不像公开（公告）号。智慧芽自动取数暂不接受申请号，请填写例如 CN114466440B、EP3869831B1 的号码`);
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),this.timeout);let response,payload;
    try{
      response=await this.fetchImpl(PATSNAP_PATENT_INFO_URL,{method:'POST',headers:{Authorization:`Bearer ${this.apiKey}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({patent_number:numbers}),signal:controller.signal});
      try{payload=await response.json();}catch{payload=null;}
    }catch(error){
      if(error.name==='AbortError')throw new AppError('智慧芽接口等待超时，请稍后重试',504);
      throw new AppError('无法连接智慧芽开放平台，请检查云服务器网络后重试',502);
    }finally{clearTimeout(timer);}
    const upstreamCode=Number(payload?.error_code || payload?.code || 0),upstreamMessage=String(payload?.error_msg || payload?.message || '').slice(0,240);
    if(!response.ok || payload?.status===false || upstreamCode){
      if([401,403].includes(response.status) || /api\s*key|apikey|authorization|auth|鉴权|密钥/i.test(upstreamMessage))throw new AppError('智慧芽 API Key 无效，或当前账号尚未开通“专利字段详情（D114）”接口',422);
      if(response.status===429 || /频率|额度|quota|limit/i.test(upstreamMessage))throw new AppError('智慧芽接口额度不足或调用过于频繁，请稍后重试或联系管理员检查套餐',429);
      throw new AppError(`智慧芽接口未返回可用数据${upstreamMessage?`：${upstreamMessage}`:''}`,502);
    }
    const rows=responseRows(payload),byNumber=new Map();
    for(const row of rows){const number=firstText(row,['pn','id','patent_number','publication_number']);if(number)byNumber.set(patentKey(number),row);}
    return numbers.map(number=>{
      const record=byNumber.get(patentKey(number)) || (numbers.length===1?rows[0]:null);
      if(!record)throw new AppError(`智慧芽没有返回专利 ${number} 的记录，请确认使用公开（公告）号`);
      const claimText=patsnapText(claimValue(record));
      if(!claimText)throw new AppError(`智慧芽记录 ${number} 没有返回完整“权利要求”字段；请确认 D114 接口权限`);
      const returnedNumber=firstText(record,['pn','id','patent_number','publication_number']) || number;
      return {patentNumber:returnedNumber,title:patsnapText(firstText(record,['title','title_cn','ti','ttl'])) || `专利 ${returnedNumber}`,claimText,sourceUrl:PATSNAP_PATENT_INFO_DOC_URL,apiEndpoint:PATSNAP_PATENT_INFO_URL};
    });
  }
}
