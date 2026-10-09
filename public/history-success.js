export function companyKeyFor(item,targetCompanies=[]){
  const suppliedName=String(item.company || '').trim(),normalized=suppliedName.toLocaleLowerCase();
  const company=targetCompanies.find(value=>value.id===item.targetCompanyId) || (normalized?targetCompanies.find(value=>[value.name,...(Array.isArray(value.aliases)?value.aliases:[])].some(alias=>String(alias || '').trim().toLocaleLowerCase()===normalized)):null);
  const name=company?.name || suppliedName || '其他公开来源';
  return company?.id || `name:${name.toLocaleLowerCase()}`;
}

export function historySuccessGroup(scope,projectId,item){
  const groups=scope?.historySuccessGroups?.[projectId] || {},companies=scope?.targetCompanies || [],primary=companyKeyFor(item,companies),name=`name:${String(item.company || '').trim().toLocaleLowerCase()}`;
  return groups[primary] || groups[name] || null;
}

export function historySuccessCompanyCount(scope,projectId){
  return Object.keys(scope?.historySuccessGroups?.[projectId] || {}).length;
}

export function historySuccessCompanyNames(scope,projectId){
  const companies=scope?.targetCompanies || [],byId=new Map(companies.map(company=>[company.id,company.name])),groups=scope?.historySuccessGroups?.[projectId] || {},names=[];
  for(const [key,record] of Object.entries(groups)){
    const companyKey=record?.companyKey || key,name=String(record?.companyName || byId.get(companyKey) || byId.get(key) || (String(companyKey).startsWith('name:')?String(companyKey).slice(5):'')).trim();
    if(name && !names.includes(name))names.push(name);
  }
  return names.sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
