import { PATENT_THEMES, patentTheme } from './theme.js';

const unique = values => [...new Set(values.filter(Boolean))];

export function intakeHumanReviewFor(document={},projectId='') {
  const reviews=document.humanReviews || {};
  // A promoted clue is rendered under a concrete patent whenever the reviewer
  // selected one. Never borrow another patent's sole review in that case: the
  // same public document may legitimately have independent conclusions for
  // several patents. The single-review fallback is retained only for genuinely
  // unassigned legacy records where no patent relationship is available.
  if(projectId && projectId!=='unassigned')return reviews[projectId] || null;
  const rows=Object.values(reviews);return rows.length===1?rows[0]:null;
}

function relationProjectIds(document={}) {
  const recorded=unique(Array.isArray(document.intakeProjectIds)?document.intakeProjectIds:[]);
  if(recorded.length)return recorded;
  // Older promoted records did not persist the patent chosen by the reviewer.
  // Prefer the patents actually accepted by the AI review over the much wider
  // local-recall list, which can contain most of the portfolio after a rescreen.
  const reviewed=unique(Array.isArray(document.scanReview?.triage?.patentProjectIds)?document.scanReview.triage.patentProjectIds:[]);
  if(reviewed.length)return reviewed;
  return unique((document.screening || []).filter(candidate=>['candidate','attached'].includes(candidate.status)).map(candidate=>candidate.projectId));
}

export function buildIntakeHierarchy(documents=[],patents=[]) {
  const patentIndex=new Map(patents.map((patent,index)=>[patent.id,{patent,index}])),themes=new Map();
  for(const document of documents){
    const projectIds=relationProjectIds(document),relations=projectIds.length?projectIds:['unassigned'];
    for(const projectId of relations){
      const info=patentIndex.get(projectId),patent=info?.patent || {id:'unassigned',patentNumber:'待确认',title:'未关联现有专利',reviewOwner:'',reviewTheme:'其他 / 待分类'},themeName=patentTheme(patent),company=String(document.company || '').trim() || '厂商待核实';
      const theme=themes.get(themeName) || {name:themeName,patents:new Map(),relations:0,documentIds:new Set()};
      const patentGroup=theme.patents.get(projectId) || {projectId,patent,index:info?.index ?? Number.MAX_SAFE_INTEGER,companies:new Map(),relations:0,documentIds:new Set()};
      const companyGroup=patentGroup.companies.get(company) || {name:company,items:[]};
      const candidate=(document.screening || []).find(row=>row.projectId===projectId) || null;
      companyGroup.items.push({document,candidate,projectId});patentGroup.companies.set(company,companyGroup);
      patentGroup.relations++;patentGroup.documentIds.add(document.id);theme.relations++;theme.documentIds.add(document.id);theme.patents.set(projectId,patentGroup);themes.set(themeName,theme);
    }
  }
  return [...themes.values()].map(theme=>({...theme,documentCount:theme.documentIds.size,patents:[...theme.patents.values()].map(group=>({...group,documentCount:group.documentIds.size,companies:[...group.companies.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))})).sort((a,b)=>a.index-b.index)})).sort((a,b)=>{
    const left=PATENT_THEMES.indexOf(a.name),right=PATENT_THEMES.indexOf(b.name);
    return (left<0?PATENT_THEMES.length:left)-(right<0?PATENT_THEMES.length:right) || a.name.localeCompare(b.name,'zh-CN');
  });
}
